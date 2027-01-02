import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { available } from "../collaboration.ts";
import { plugins } from "./plugins.ts";

it("people chat writes once without starting Pi and uses caller permissions", async (t) => {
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
		const stranger = server.token(await person(server, { name: "Other", in: [], role: "viewer" }, context));
		const base = { session, conversation: "1" };
		const chat = { ...base, action: "sendPeople", requestId: crypto.randomUUID(), text: "@Pi stays plain text" };
		for (const action of ["here", "sessionPlugins", "sendPeople"])
			assert.equal((await post(action === "sendPeople" ? chat : { ...base, action }, stranger)).status, 403);
		assert.equal((await post(chat, reader)).status, 403);
		for (const extra of [
			{ text: " " },
			{ requestId: "" },
			{ text: "x".repeat(12001) },
			{ refs: "[]" },
			{ to: "agent" },
			{ attachments: "[]" },
		])
			assert.equal((await post({ ...chat, ...extra })).status, 400);
		assert.equal((await post({ ...chat, conversation: "42" })).status, 403);
		const check = async (action: string, auth = token) => {
			const reply = await post({ ...base, action }, auth);
			assert.equal(reply.status, 200);
			assert.equal(reply.headers.get("cache-control"), "no-store");
			return reply.json();
		};
		assert.deepEqual(await check("sessionPlugins", reader), { plugins: [] });
		assert.deepEqual(await check("sessionPlugins"), { plugins: [] });
		const abort = new AbortController();
		const open = fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
			method: "POST",
			signal: abort.signal,
			headers: { "Content-Type": "application/json", authorization: `Bearer ${reader}` },
			body: JSON.stringify({ ...base, action: "watchPanes", here: "1" }),
		}).catch(() => null);
		try {
			let here = await check("here");
			for (let i = 0; i < 20 && !here.count; i++) {
				await delay(100);
				here = await check("here");
			}
			assert.deepEqual(here, { send: true, people: [{ name: "Reader", me: false }], count: 1 });
			assert.equal((await check("here", reader)).send, false);
		} finally {
			abort.abort();
			await open;
		}
		for (let i = 0; i < 2; i++) assert.equal((await post(chat)).status, 200);
		let rows = (await check("thread", reader)).messages;
		for (let i = 0; i < 20 && !rows.length; i++) {
			await delay(100);
			rows = (await check("thread", reader)).messages;
		}
		assert.equal(rows.length, 1);
		assert.match(rows[0].author, / · To people$/);
		assert.equal(rows[0].assistant, false);
		assert.equal(rows[0].text, chat.text);
		assert.deepEqual((await check("history", reader)).messages, rows);
		assert.ok(!JSON.stringify(rows).includes("mentions"));
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
it("only advertises known loaded session plugins", () => {
	const row = (name: string, kind = "loaded") => ({ manifest: { name }, state: { kind } });
	assert.deepEqual(
		available([
			row("bscott.github"),
			row("bscott.actions", "failed"),
			row("bscott.github"),
			row("pi.other"),
			row("bscott.arena", "off"),
			row("bscott.artifacts"),
		]),
		["bscott.artifacts", "bscott.github"],
	);
});
