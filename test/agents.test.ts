import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	owner,
	person,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("lists live and archived subagents with caller access and redacted state", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const worker = await testModelProvider(
			server,
			{ workspace: pi, by, name: "Helper", script: ["Notes are ready."] },
			context,
		);
		const provider = await testModelProvider(
			server,
			{
				workspace: pi,
				by,
				script: [
					callAnswer("codemode", {
						code: `const start=tools.pi__subagents__tools__spawn;const model={provider:"${worker}",model:"faux-1",thinking:"off"};await start({name:"Copy editor",task:"Review the notes",model,wait:true,tools:[]});return await start({name:"Proofreader",task:"Check spelling",model,once:true,tools:[]})`,
					}),
					"Done",
				],
			},
			context,
		);
		const { project, session } = await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const { workspace: project } = await root.makeWorkspace!(
				{ kind: Project.name, name: "Duo tests", input: { folder: server.home } },
				ctx,
			);
			const p = await ctx.get(Workspace, { workspace: project });
			const { workspace: session } = await p.makeWorkspace!(
				{
					kind: SessionWorkspace.name,
					name: "Faux",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
				},
				ctx,
			);
			return { project, session };
		}, context);
		const token = server.token(by);
		const reader = server.token(await person(server, { name: "Reader", in: [project], role: "viewer" }, context));
		const post = (body: unknown, auth = token) =>
			fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "Content-Type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
				body: JSON.stringify(body),
			});
		const base = { session, conversation: "1" };
		const read = async (auth = token) => {
			const res = await post({ ...base, action: "agents" }, auth);
			assert.equal(res.status, 200);
			return (await res.json()) as {
				active: { name: string; conversation: string; state: string }[];
				archived: { name: string }[];
			};
		};
		assert.deepEqual(await read(), { active: [], archived: [] });
		assert.equal(
			(await post({ ...base, action: "send", requestId: crypto.randomUUID(), text: "Prepare the release notes" }))
				.status,
			200,
		);
		let list = await read();
		for (let i = 0; i < 60 && !list.archived.length; i++) {
			await delay(150);
			list = await read();
		}
		assert.equal(list.active[0]?.name, "Copy editor");
		assert.equal(list.archived[0]?.name, "Proofreader");
		assert.deepEqual(Object.keys(list.active[0]!).sort(), [
			"conversation",
			"forked",
			"model",
			"name",
			"state",
			"updated",
		]);
		assert.equal((await read(reader)).active[0]?.name, "Copy editor");
		const stranger = server.token(await person(server, { name: "Other" }, context));
		assert.equal((await post({ ...base, action: "agents" }, stranger)).status, 403);
		const thread = async (conversation: string, agents?: string) =>
			(await (await post({ action: "thread", session, conversation, agents }, reader)).json()) as {
				messages: { text: string }[];
				agentBadge?: { total: number; busy: number };
			};
		assert.equal((await thread("1")).agentBadge, undefined);
		assert.deepEqual((await thread("1", "1")).agentBadge, { total: 1, busy: 0 });
		assert.ok((await thread(list.active[0]!.conversation)).messages.some((m) => m.text === "Notes are ready."));
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
