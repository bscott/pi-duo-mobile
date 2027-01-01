import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

it("uses caller grants, project defaults, real transcripts and idempotent sends", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(
			server,
			{ workspace: pi, by, script: [callAnswer("bash", { command: "sleep 2" }), "ok"] },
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
		assert.equal((await post({ action: "sessions" }, "")).status, 401);
		const create = { action: "create", project, title: "From phone" };
		assert.equal((await post(create, reader)).status, 403);
		const created = await post(create);
		assert.equal(created.status, 200);
		const { id } = (await created.json()) as { id: string };
		const res = await post({ action: "sessions" });
		assert.equal(res.status, 200);
		const data = (await res.json()) as {
			attachments: boolean;
			pushAvailable: boolean;
			companion: { id: string; version: string };
			extensions: unknown[];
			sessions: { id: string; conversation: string }[];
			projects: { id: string }[];
		};
		assert.equal(data.attachments, true);
		assert.equal(data.pushAvailable, false);
		const instance = crypto.randomUUID();
		const push = { action: "push", instance, events: "done", token: instance.replaceAll("-", "") };
		assert.deepEqual(await (await post(push)).json(), { enabled: false, available: false });
		assert.deepEqual(await (await post({ action: "pushTest", instance })).json(), { sent: false });
		assert.deepEqual(data.extensions, []);
		const manifest = JSON.parse(await readFile("plugin.json", "utf8"));
		assert.deepEqual(data.companion, { id: manifest.name, version: manifest.version });
		assert.equal(data.companion.version, JSON.parse(await readFile("package.json", "utf8")).version);
		assert.ok(data.projects.some((p) => p.id === project));
		assert.ok(data.sessions.some((s) => s.id === id));
		const conversation = data.sessions.find((s) => s.id === session)?.conversation;
		const send = { action: "send", session, conversation, text: "Hello from Duo", requestId: crypto.randomUUID() };
		assert.equal((await post({ ...send, text: "" })).status, 400);
		assert.equal((await post({ ...send, requestId: "-".repeat(36) })).status, 400);
		assert.equal((await post(send, reader)).status, 403);
		assert.equal((await post(send)).status, 200);
		assert.equal((await post(send)).status, 200);
		const follow = { ...send, text: "Follow-up while working", requestId: crypto.randomUUID() };
		assert.equal((await post(follow)).status, 200);
		const query = { action: "thread", session, conversation };
		const immediate = (await (await post(query)).json()) as { messages: { text: string; queued?: boolean }[] };
		assert.equal(immediate.messages.find((m) => m.text === follow.text)?.queued, true);
		for (let i = 0; ; i++) {
			const result = await post({ action: "thread", session, conversation });
			assert.equal(result.status, 200);
			const { messages } = (await result.json()) as { messages: { id: number; assistant: boolean; text: string }[] };
			if (messages.filter((m) => m.assistant).length >= 2) {
				assert.deepEqual(
					messages.filter((m) => !m.assistant).map((m) => m.text),
					[send.text, follow.text],
				);
				assert.ok(messages.every((m) => Number.isInteger(m.id)));
				break;
			}
			assert.ok(i < 60);
			await delay(200);
		}
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
