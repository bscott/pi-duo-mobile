import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type ConversationKey, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { plugins } from "./plugins.ts";

it("pages and searches displayed messages, checks typed mentions and compaction access", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(server, { workspace: pi, by, script: ["Model changed"] }, context);
		const { project, session } = await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const { workspace: project } = await root.makeWorkspace!(
				{ kind: Project.name, name: "Duo tests", input: { folder: server.home } },
				ctx,
			);
			const p = await ctx.get(Workspace, { workspace: project });
			await p.makeWorkspace!(
				{
					kind: SessionWorkspace.name,
					name: "Source notes",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
				},
				ctx,
			);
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

		const call = async (action: string, fields: Record<string, string> = {}, auth = token) => {
			const res = await post({ ...base, action, ...fields }, auth);
			assert.equal(res.status, 200, action);
			assert.equal(res.headers.get("cache-control"), "no-store");
			return (await res.json()) as {
				rows: { kind: string; id: string; label: string }[];
				messages: { id: number; text: string }[];
				next: string | null;
				canCompact?: boolean;
				before?: string;
			};
		};
		const stranger = server.token(await person(server, { name: "Other" }, context));
		for (const action of ["mentions", "history", "compact"])
			assert.equal((await post({ ...base, action }, stranger)).status, 403);
		assert.equal((await post({ ...base, action: "mentions" }, reader)).status, 403);
		assert.equal((await post({ ...base, action: "compact", instructions: "" }, reader)).status, 403);
		assert.equal((await call("thread", { tools: "1" }, reader)).canCompact, false);
		assert.equal((await call("thread", { tools: "1" })).canCompact, true);
		assert.equal((await post({ ...base, action: "compact", instructions: 1 })).status, 400);
		assert.equal((await post({ ...base, action: "history", before: "0" })).status, 400);
		assert.equal((await post({ ...base, action: "history", query: "a".repeat(201) })).status, 400);
		const refs = (await call("mentions")).rows;
		const piRef = refs.find((r) => r.kind === "agent");
		const src = refs.find((r) => r.label === "Source notes");
		const who = refs.find((r) => r.kind === "person");
		assert.ok(piRef);
		assert.ok(who);
		assert.ok(src);
		assert.ok(!refs.find((r) => r.kind === "session" && r.id === session));
		const msg = {
			...base,
			action: "sendRefs",
			text: "Early lighthouse",
			requestId: crypto.randomUUID(),
			refs: JSON.stringify([piRef, who]),
		};
		assert.equal((await post({ ...msg, refs: JSON.stringify([{ ...piRef, label: "Fake" }]) })).status, 409);
		assert.equal((await post({ ...msg, refs: JSON.stringify([who, who]) })).status, 400);
		assert.equal((await post({ ...msg, refs: JSON.stringify([{ ...who, subject: {} }]) })).status, 400);
		assert.equal((await post(msg, reader)).status, 403);
		for (let i = 0; i < 2; i++) assert.equal((await post(msg)).status, 200);
		const wait = async (word: string) => {
			for (let i = 0; i < 80; i++) {
				const page = await call("thread", { controls: "1" });
				if (page.messages.some((m) => m.id > 0 && m.text.includes(word))) return;
				await delay(50);
			}
			assert.fail("missing test input");
		};
		await wait("Early lighthouse");
		await client.root(async (ctx) => {
			const thread = await ctx.get(AgentConversation, {
				session: sessionOf(session),
				conversation: "1" as ConversationKey,
			});
			const page = await thread.entries!({ limit: 40 }, ctx);
			assert.equal(page.items.flatMap((e) => inputMentions(e as EntryRecord)).length, 2);
		}, context);
		const match = await call("history", { query: "LIGHTHOUSE" }, reader);
		assert.equal(match.messages.length, 1);
		assert.ok(match.messages[0]?.text.includes("@pi"));
		assert.deepEqual((await call("history", { query: "this session’s agent" })).messages, []);
		const id = String(match.messages[0]!.id);
		assert.ok((await call("history", { around: id })).messages.some((m) => String(m.id) === id));
		assert.ok(!(await call("history", { before: String(Number(id) - 1) })).messages.some((m) => String(m.id) === id));
		const attempt = await post({
			...msg,
			action: "steerRefs",
			text: "Other session",
			requestId: crypto.randomUUID(),
			refs: JSON.stringify([src]),
		});
		assert.equal(attempt.status, 409);
		assert.equal((await post({ ...base, action: "mentions", refs: msg.refs })).status, 200);
		assert.equal((await post({ ...base, action: "mentions", refs: JSON.stringify([src]) })).status, 409);
		for (let i = 0; i < 27; i++) {
			const text = `Field note ${i}.`;
			await call("send", { text, requestId: crypto.randomUUID() });
			await wait(text);
		}
		const recent = await call("history");
		assert.ok(recent.next);
		const older = await call("history", { before: recent.next });
		assert.ok(older.messages.some((m) => m.id === Number(id)));
		assert.ok(!older.messages.some((m) => recent.messages.some((r) => r.id === m.id)));
		const compacted = await post({ ...base, action: "compact", instructions: "Keep field notes." });
		assert.ok([200, 409].includes(compacted.status));
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
