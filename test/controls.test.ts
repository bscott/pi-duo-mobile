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

it("guards run controls by caller, item, conversation and live run", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(
			server,
			{ workspace: pi, by, script: [callAnswer("bash", { command: "sleep 45" }), "ok"] },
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
		const viewer = reader;
		const other = server.token(
			await person(server, { name: "Teammate", in: [project], role: "participant" }, context),
		);
		const call = async (action: string, extra: Record<string, string> = {}, auth = token) => {
			const res = await post({ ...base, action, ...extra }, auth);
			assert.equal(res.status, 200, action);
			return (await res.json()) as {
				sent?: boolean;
				changed?: boolean;
				messages: { id: number; text: string; delivery?: string; plain?: boolean }[];
				controls?: {
					run?: string;
					send: boolean;
					stop?: boolean;
					withdraw: boolean;
					returned: { item: number; text?: string }[];
				};
			};
		};
		const read = (auth = token) => call("thread", { controls: "1" }, auth);
		const send = (text: string) => ({ text, requestId: crypto.randomUUID() });
		assert.equal((await call("send", send("Begin"))).sent, true);
		let live = await read();
		for (let i = 0; !live.controls?.run && i < 60; i++) {
			await delay(100);
			live = await read();
		}
		assert.ok(live.controls?.run);
		const run = live.controls.run;
		// Wait for Pi's workspace activity projection, then ensure a running session can't be archived.
		const peek = async () => {
			const res = await post({ action: "workspaceInfo", workspace: session });
			assert.equal(res.status, 200);
			return (await res.json()) as { canArchive: boolean };
		};
		for (let i = 0; i < 40 && (await peek()).canArchive; i++) await delay(50);
		assert.equal((await peek()).canArchive, false);
		assert.equal(
			(await post({ action: "archiveSession", workspace: session, parent: project, expected: "Faux" })).status,
			409,
		);
		assert.equal(live.controls.stop, true);
		assert.equal(live.controls.send, true);
		assert.equal((await read(viewer)).controls?.send, false);
		assert.equal((await read(viewer)).controls?.stop, false);
		assert.equal((await call("thread")).controls, undefined);
		assert.equal((await post({ ...base, action: "steer", ...send("Denied") }, viewer)).status, 403);
		assert.equal((await post({ ...base, action: "stop", run }, viewer)).status, 403);
		assert.equal((await post({ ...base, action: "stop" })).status, 400);
		assert.equal((await call("stop", { run: "s:98765999" })).changed, false);
		const submitted = send("   edit me\n");
		await call("send", submitted);
		await call("send", submitted);
		const mine = (await read()).messages.filter((m) => m.delivery === "followUp");
		assert.equal(mine.length, 1);
		assert.equal(mine[0]?.plain, true);
		assert.equal(mine[0]?.text, submitted.text);
		const item = String(-1 - mine[0]!.id);
		assert.equal((await post({ ...base, action: "withdraw", item: "0" })).status, 400);
		assert.equal((await post({ ...base, action: "withdraw", item }, viewer)).status, 403);
		assert.equal((await call("withdraw", { item }, other)).changed, false);
		assert.ok(!(await read(other)).messages.some((m) => m.text === submitted.text));
		const race = await Promise.all([call("withdraw", { item }), call("withdraw", { item })]);
		assert.deepEqual(race.map((r) => r.changed).sort(), [false, true]);
		assert.equal((await call("withdraw", { item })).changed, false);
		await call("send", send("return mine"));
		await call("send", send("return theirs"), other);
		await call("steer", send("change direction"));
		const page = await read();
		assert.ok(page.messages.some((m) => m.delivery === "steer" && m.text === "change direction"));
		assert.equal((await call("stop", { run })).changed, true);
		let after = await read();
		for (let i = 0; !after.controls?.returned.length && i < 40; i++) {
			await delay(100);
			after = await read();
		}
		assert.equal(after.controls?.run, undefined);
		assert.equal((await call("stop", { run })).changed, false);
		assert.deepEqual(after.controls?.returned.map((r) => r.text).sort(), ["change direction", "return mine"]);
		assert.deepEqual(
			(await read(other)).controls?.returned.map((r) => r.text),
			["return theirs"],
		);
		assert.deepEqual((await read(viewer)).controls?.returned, []);
		const take = { item: String(after.controls!.returned[0]!.item) };
		assert.equal((await call("restore", take, other)).changed, false);
		assert.equal((await call("restore", take)).changed, true);
		assert.equal((await call("restore", take)).changed, false);
		assert.equal((await read()).controls?.returned.length, 1);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
