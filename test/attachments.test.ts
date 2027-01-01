import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, type SessionId, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { type ConversationKey, INPUT_ENTRY, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	owner,
	person,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { attachmentIds, uploadInfo, uuid } from "../attachments.ts";
import { plugins } from "./plugins.ts";

it("accepts bounded leaf names, decimal byte counts and a string of unique UUIDs only", () => {
	const name = "é".repeat(60);
	assert.deepEqual(uploadInfo(name, "16777216"), { name, size: 16777216 });
	for (const bad of [
		"",
		".",
		"..",
		" ",
		"a/b",
		"a\\b",
		"C:a",
		"a\nb",
		"a\u0000b",
		"a\u202eb",
		"\ud800",
		`${name}x`,
		1,
	])
		assert.equal(uploadInfo(bad, "1"), undefined);
	for (const bad of ["", "0", "1.1", "-1", "+1", "1e2", "16777217", 1]) assert.equal(uploadInfo(name, bad), undefined);
	const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
	assert.deepEqual(attachmentIds(JSON.stringify(ids)), ids);
	for (const bad of [
		ids,
		"[",
		"[]",
		'["path"]',
		JSON.stringify([ids[0], ids[0]]),
		JSON.stringify([...ids, crypto.randomUUID()]),
	])
		assert.equal(attachmentIds(bad), undefined);
});

it("lands real Pi Files uploads for one sign-in, shows only labels and retries a queued send once", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const { pi } = await thingsStore(server.host, context);
		const provider = await testModelProvider(
			server,
			{ workspace: pi, by, script: [callAnswer("bash", { command: "sleep 2" }), "First", "Second"] },
			context,
		);
		const { project, session } = await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const { workspace: project } = await root.makeWorkspace!(
				{ kind: Project.name, name: "Uploads", input: { folder: server.home } },
				ctx,
			);
			const place = await ctx.get(Workspace, { workspace: project });
			const { workspace: session } = await place.makeWorkspace!(
				{
					kind: SessionWorkspace.name,
					name: "Test",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
				},
				ctx,
			);
			return { project, session };
		}, context);
		// The test authenticator alone cannot issue real one-use Pi Files URLs. Use isolated device sign-ins.
		const device = (who = by) =>
			server.host.root(
				async (ctx) =>
					(await ctx.get(SignIns, {})).issue(
						{
							person: who.person,
							name: who.name,
							provider: "test",
							subject: who.person,
							label: "Test",
							kind: "device",
						},
						ctx,
					),
				context,
			);
		const { token } = await device();
		const second = await device();
		const reader = server.token(await person(server, { name: "Viewer", in: [project], role: "viewer" }, context));
		const origin = `http://127.0.0.1:${server.port}`;
		const post = (fields: Record<string, unknown>, auth = token) =>
			fetch(`${origin}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${auth}` },
				body: JSON.stringify({ session, conversation: "1", ...fields }),
			});
		const body = "expanded fixture content";
		const attach = { action: "attach", name: "test note.txt", size: String(body.length) };
		assert.equal((await post(attach, reader)).status, 403);
		assert.equal((await post({ ...attach, name: "../other" })).status, 400);
		assert.equal((await post({ ...attach, path: "/other" })).status, 400);
		const reserve = async (name: string, size = attach.size) => {
			const response = await post({ ...attach, name, size });
			assert.equal(response.status, 200, "reserve");
			assert.equal(response.headers.get("cache-control"), "no-store");
			const { id, url } = (await response.json()) as { id: string; url: string };
			assert.ok(uuid.test(id));
			assert.ok(url.startsWith(`/x/pi.files/upload/${session}/`) && url.includes("?"));
			return { id, put: () => fetch(origin + url, { method: "PUT", body, redirect: "error" }) };
		};
		const participant = await device(
			await person(server, { name: "Sender", in: [session], role: "participant" }, context),
		);
		for (const [auth, places] of [
			[participant.token, []],
			[reader, [project]],
		] as const) {
			const response = await post({ action: "sessions" }, auth);
			assert.equal(response.status, 200, "invited caller refresh");
			const inbox = (await response.json()) as { sessions: { id: string }[]; projects: { id: string }[] };
			assert.deepEqual(
				inbox.sessions.map((s) => s.id),
				[session],
			);
			assert.deepEqual(
				inbox.projects.map((p) => p.id),
				places,
			);
		}
		const readUpload = await post({ ...attach, name: "Résumé ①.txt" }, participant.token);
		assert.equal(readUpload.status, 200);
		const slot = (await readUpload.json()) as { url: string };
		assert.ok(slot.url.includes("&slot="));
		assert.equal((await fetch(origin + slot.url, { method: "PUT", body, redirect: "error" })).status, 200);
		const first = await reserve(attach.name);
		const next = await reserve("second.txt");
		const third = await reserve("third.txt");
		const wrong = await reserve("wrong.txt", "1");
		const send = {
			action: "sendFiles",
			requestId: crypto.randomUUID(),
			text: "Read",
			attachments: JSON.stringify([first.id, next.id]),
		};
		assert.equal((await post({ ...send, action: "send" })).status, 400);
		assert.equal((await post({ ...send, attachments: [first.id] })).status, 400);
		assert.equal((await post({ ...send, attachments: JSON.stringify([crypto.randomUUID()]) })).status, 410);
		const full = [await reserve("a", "16777216"), await reserve("b", "16777216")];
		assert.equal(
			(await post({ ...send, attachments: JSON.stringify([...full.map((f) => f.id), first.id]) })).status,
			413,
		);
		assert.equal((await wrong.put()).status, 200);
		assert.equal((await post({ ...send, attachments: JSON.stringify([wrong.id]) })).status, 410);
		assert.equal((await first.put()).status, 200);
		assert.ok(!(await first.put()).ok);
		assert.equal((await post(send)).status, 410, "missing second file");
		assert.equal((await next.put()).status, 200);
		assert.equal((await third.put()).status, 200);
		assert.equal((await post(send, reader)).status, 403);
		assert.equal((await post(send, second.token)).status, 403);
		assert.equal((await post({ ...send, conversation: "2" })).status, 403);
		const messages = async () => {
			const response = await post({ action: "thread" });
			assert.equal(response.status, 200);
			const page = (await response.json()) as { messages: { text: string; queued?: boolean; assistant: boolean }[] };
			assert.ok(!JSON.stringify(page).includes(body));
			return page.messages;
		};
		assert.deepEqual(await messages(), []);
		assert.deepEqual(await (await post(send)).json(), { sent: true });
		const queued = {
			...send,
			text: "Afterwards",
			attachments: JSON.stringify([third.id]),
			requestId: crypto.randomUUID(),
		};
		assert.equal((await post(queued)).status, 200);
		const follow = {
			...send,
			action: "steerFiles",
			text: "",
			attachments: JSON.stringify([third.id]),
			requestId: crypto.randomUUID(),
		};
		assert.equal((await post(follow)).status, 200);
		assert.deepEqual(await (await post(follow)).json(), { sent: true });
		assert.equal((await messages()).find((m) => m.text === "@third.txt")?.queued, true);
		const active = (await (await post({ action: "thread", controls: "1" })).json()) as {
			messages: { id: number; text: string; delivery?: string; plain?: boolean }[];
		};
		const file = active.messages.find((m) => m.text === "@third.txt");
		assert.equal(file?.delivery, "steer");
		assert.equal(file?.plain, false);
		assert.deepEqual(await (await post({ action: "withdraw", item: String(-1 - file!.id) })).json(), {
			changed: false,
		});
		for (let i = 0; ; i++) {
			const page = await messages();
			if (page.some((m) => m.text === "Second")) break;
			assert.ok(i < 60);
			await delay(200);
		}
		assert.deepEqual(await (await post(send)).json(), { sent: true });
		assert.deepEqual(
			(await messages()).filter((m) => !m.assistant).map((m) => m.text),
			["Read\n@test note.txt @second.txt", "@third.txt", "Afterwards\n@third.txt"],
		);
		await client.root(async (ctx) => {
			const thread = await ctx.get(AgentConversation, {
				session: session as SessionId,
				conversation: "1" as ConversationKey,
			});
			const entries = (await thread.entries!({ limit: 20 }, ctx)).items as EntryRecord[];
			const mentions = entries.filter((e) => e.kind === INPUT_ENTRY).flatMap((e) => inputMentions(e));
			assert.equal(mentions.length, 4);
			assert.ok(mentions.every((m) => m.type === "pi.files.file" && m.blocks > 0));
		}, context);
		assert.equal(server.errors.length, 0);
	} finally {
		await server.close(context);
	}
});
