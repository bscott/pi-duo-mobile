import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("lists only readable session models, checks Configure and refuses stale or unsupported choices", async (t) => {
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
		const base = { session, conversation: "1" };
		const viewer = reader;
		const other = server.token(
			await person(server, { name: "Teammate", in: [project], role: "participant" }, context),
		);

		const read = async (auth = token, action = "models") => {
			const res = await post({ ...base, action }, auth);
			assert.equal(res.status, 200);
			assert.equal(res.headers.get("cache-control"), "no-store");
			return (await res.json()) as {
				current: { provider: string; model: string; thinking: string };
				options?: { model: string; levels: string[]; window: number }[];
				editable: boolean;
				cost?: { session: number };
			};
		};
		const list = await read();
		assert.equal(list.editable, true);
		assert.equal(list.current.model, "faux-1");
		const options = list.options!;
		assert.deepEqual(options.map((r) => r.model).sort(), ["faux-1", "faux-thinking"]);
		assert.equal(options[0]?.window, 128000);
		assert.deepEqual(options.find((r) => r.model === "faux-1")?.levels, ["off"]);
		assert.ok(options.find((r) => r.model === "faux-thinking")?.levels.includes("high"));
		assert.deepEqual(Object.keys(options[0]!).sort(), [
			"levels",
			"model",
			"provider",
			"providerName",
			"title",
			"window",
		]);
		assert.equal((await read(token, "modelStatus")).options, undefined);
		const stranger = server.token(await person(server, { name: "Elsewhere", in: [], role: "viewer" }, context));
		const change = {
			...base,
			action: "setModel",
			provider,
			model: "faux-thinking",
			thinking: "high",
			expected: JSON.stringify(list.current),
		};
		for (const auth of [viewer, other]) {
			assert.equal((await read(auth)).editable, false);
			assert.equal((await post(change, auth)).status, 403);
		}
		assert.equal((await post({ ...base, action: "models" }, stranger)).status, 403);
		assert.equal((await post(change, stranger)).status, 403);
		assert.equal((await post({ ...change, conversation: "9999", expected: "null" })).status, 403);
		assert.equal((await post({ ...change, thinking: "invalid" })).status, 400);
		assert.equal((await post({ ...change, expected: "{}" })).status, 400);
		assert.equal((await post({ ...change, conversation: "" })).status, 400);
		assert.equal((await post({ ...change, model: "faux-1" })).status, 409);
		assert.equal((await post({ ...change, provider: crypto.randomUUID() })).status, 409);
		assert.equal((await post({ ...change, model: "unlisted" })).status, 409);
		assert.equal((await post({ ...change, expected: "null" })).status, 409);
		assert.equal((await post(change)).status, 200);
		const now = await read();
		assert.deepEqual(now.current, { provider, model: "faux-thinking", thinking: "high" });
		assert.equal((await post({ ...change, thinking: "low" })).status, 409);
		assert.equal((await post({ ...change, thinking: "low", expected: JSON.stringify(now.current) })).status, 200);
		assert.equal((await read()).current.thinking, "low");
		assert.equal(
			(await post({ ...base, action: "send", text: "Test this model", requestId: crypto.randomUUID() })).status,
			200,
		);
		for (let i = 0; i < 60; i++) {
			const data = (await (await post({ ...base, action: "thread", details: "usage" })).json()) as {
				messages: { author: string; kind?: string }[];
			};
			if (data.messages.some((m) => m.kind === "usage" && m.author === "faux-thinking")) break;
			assert.ok(i < 59);
			await delay(100);
		}
		assert.equal((await read()).cost?.session, 0);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});

import { measured } from "../models.ts";

it("exposes numeric usage only, never stale context across resets", () => {
	const usage = { input: 15, output: 5, cacheRead: 6, cacheWrite: 2 };
	const first = {
		kind: "pi.assistant",
		model: [{ role: "assistant", usage, content: ["private"], stopReason: "stop" }],
	};
	assert.deepEqual(measured([first]), { ...usage, tokens: 28 });
	assert.equal(measured([first, { kind: "pi.reset" }]), undefined);
	assert.equal(measured([first, { kind: "pi.compaction" }]), undefined);
	assert.equal(measured([first, { head: 1 }]), undefined);
	assert.equal(measured([{ kind: "pi.tool-result" }]), undefined);
	assert.equal(
		measured([{ kind: "pi.assistant", model: [{ role: "assistant", usage, stopReason: "aborted" }] }]),
		undefined,
	);
});
