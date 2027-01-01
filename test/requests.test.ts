import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agentTool, BACKGROUND_CONTEXT as context, Request, RequestInbox, Workspace } from "@earendil-works/pi-roam/v1";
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
import { prompt } from "../requests.ts";
import { plugins } from "./plugins.ts";

it("shows Make only to the responder in the right conversation, without prefill or reason", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(
			server,
			{
				workspace: pi,
				by,
				script: [
					callAnswer("codemode", {
						code: `return await tools.${agentTool(Workspace.name, "request")}({kind:"pi.providers.xai", why:"Private test purpose",prefill:{name:"Private suggestion"}})`,
					}),
					"ok",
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
		const read = async (fields: Record<string, string>, auth = token) => {
			const response = await post({ action: "thread", ...base, ...fields }, auth);
			assert.equal(response.status, 200);
			return (await response.json()) as { requests?: { id: string; kind: string }[] };
		};
		assert.equal(
			(await post({ action: "send", ...base, text: "Test request", requestId: crypto.randomUUID() })).status,
			200,
		);
		const query = { requests: "1" };
		const request = await client.root(async (ctx) => {
			const inbox = await ctx.get(RequestInbox, {});
			for (let i = 0; i < 100; i++) {
				const row = (await inbox.actionablePage({ limit: 10 }, ctx)).rows.find(
					(row) => row.conversation?.session === session,
				);
				if (row?.conversation?.entry) {
					const ref = row.conversation;
					assert.equal(prompt(row, ref.session, "2"), undefined);
					assert.equal(prompt(row, crypto.randomUUID() as typeof ref.session, ref.key), undefined);
					assert.equal(prompt({ ...row, available: false }, ref.session, ref.key), undefined);
					assert.equal(prompt({ ...row, youAnswered: true }, ref.session, ref.key), undefined);
					assert.equal(prompt({ ...row, youDeclined: true }, ref.session, ref.key), undefined);
					assert.equal(prompt({ ...row, canAnswer: false }, ref.session, ref.key), undefined);
					assert.equal(prompt({ ...row, conversation: { ...ref, entry: "0" } }, ref.session, ref.key), undefined);
					assert.equal(prompt({ ...row, type: "pi.things.question" }, ref.session, ref.key)?.kind, "question");
					assert.equal(prompt({ ...row, type: "pi.things.elevation" }, ref.session, ref.key)?.kind, "review");
					assert.equal(prompt({ ...row, input: {} }, ref.session, ref.key)?.kind, "make");
					return row.request;
				}
				await delay(100);
			}
			throw Error("No committed Make request");
		}, context);
		assert.equal((await read({})).requests, undefined);
		const shown = await read(query);
		assert.deepEqual(shown.requests, [{ id: request, kind: "provider" }]);
		assert.doesNotMatch(JSON.stringify(shown), /Private test purpose|Private suggestion/);
		assert.deepEqual((await read(query, reader)).requests, []);
		const stranger = server.token(await person(server, { name: "Other" }, context));
		assert.equal((await post({ action: "thread", ...base, ...query }, stranger)).status, 403);
		await client.root(async (ctx) => {
			const detail = await ctx.get(Request, { request });
			await detail.decline!({}, ctx);
		}, context);
		assert.deepEqual((await read(query)).requests, []);
	} finally {
		await server.close(context);
	}
});
