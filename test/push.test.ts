import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, Question, type SessionId, Workspace } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { MySignIns, signInOf } from "@earendil-works/pi-roam/v1/sign-in";
import {
	agentAsks,
	owner,
	person,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { changes, type Event, type Snapshot } from "../push-events.ts";
import { plugins } from "./plugins.ts";

it("compares final answers, failures and real requests without replay or busy/stop alerts", () => {
	const all: Event[] = ["done", "failed", "request"];
	const base: Snapshot = {
		at: 100,
		sessions: new Map([
			["answer", { answeredAt: 9, failed: false, touchedAt: 77 }],
			["stopped", { answeredAt: 8, failed: false, touchedAt: 78 }],
			["failure", { answeredAt: 0, failed: false, touchedAt: 79 }],
		]),
		requests: new Map([["previous", 80]]),
	};
	const now: Snapshot = {
		at: 200,
		sessions: new Map([
			["answer", { answeredAt: 12, failed: false, touchedAt: 102 }],
			["stopped", { answeredAt: 8, failed: false, touchedAt: 103 }],
			["failure", { answeredAt: 123, failed: true, touchedAt: 123 }],
			["old", { answeredAt: 30, failed: true, touchedAt: 80 }],
			["new", { answeredAt: 120, failed: false, touchedAt: 120 }],
		]),
		requests: new Map([
			["previous", 80],
			["old", 90],
			["opaque:123", 150],
		]),
	};
	assert.deepEqual(changes(all, undefined, now), []);
	assert.deepEqual(changes(all, base, now), [
		{ event: "request", target: "opaque:123" },
		{ event: "done", target: "answer" },
		{ event: "failed", target: "failure" },
		{ event: "done", target: "new" },
	]);
	assert.deepEqual(changes(["failed"], base, now), [{ event: "failed", target: "failure" }]);
	assert.deepEqual(changes(all, now, now), []);
	assert.deepEqual(changes(all, base, { ...now, at: 100_000 }), []);
});

it("scopes opt-in, delivery and revocation to real link sign-ins and their own inbox", async (t) => {
	const installed = await plugins(t);
	// Stub the transport only in the disposable test plugin, never contacting Apple or recording tokens.
	await writeFile(
		`${installed[0]}/apns.ts`,
		`
		import { appendFileSync, existsSync } from "node:fs";
		export async function loadProvider(dir) {
			return { async send({ token, ...alert }) {
				if (existsSync(dir + "/invalid")) return "invalid";
				appendFileSync(dir + "/observed", JSON.stringify(alert) + "\\n");
				return "accepted";
			}};
		}
	`,
	);
	let server = await testServer({ plugins: installed }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(server, { workspace: pi, by, script: ["private response"] }, context);
		const make = () =>
			client.root(async (ctx) => {
				const root = await ctx.get(Workspace, { workspace: pi });
				const { workspace } = await root.makeWorkspace!(
					{
						kind: SessionWorkspace.name,
						name: "private session",
						input: { model: { provider, model: "faux-1", thinking: "off" } },
					},
					ctx,
				);
				return workspace as SessionId;
			}, context);
		const visible = await make();
		const hidden = await make();
		const reader = await person(server, { name: "Reader", in: [visible], role: "editor" }, context);
		const issue = (who = reader, provider = "link") =>
			server.host.root(
				async (ctx) =>
					(await ctx.get(SignIns, {})).issue(
						{ person: who.person, name: who.name, provider, subject: who.person, label: "Test", kind: "browser" },
						ctx,
					),
				context,
			);
		// Redeem the same one-time link the app uses on a direct origin.
		const origin = `http://127.0.0.1:${server.port}`;
		const { url } = await server.host.root(
			async (ctx) => (await ctx.get(MySignIns, {})).linkDevice({ origin }, ctx),
			context,
			{ principal: reader },
		);
		const link = new URL(url);
		assert.equal(link.origin, origin);
		const redeemed = await fetch(origin + link.pathname, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ token: link.hash.slice(1) }),
		});
		assert.equal(redeemed.status, 200);
		const phone = (await redeemed.json()) as { token: string };
		const signIn = signInOf(phone.token);
		assert.ok(signIn);
		const other = await issue();
		const admin = await issue(by);
		const post = (body: unknown, auth = phone.token) =>
			fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
				body: JSON.stringify(body),
			});
		const json = async (body: unknown, auth?: string) => {
			const res = await post(body, auth);
			assert.equal(res.status, 200);
			assert.equal(res.headers.get("cache-control"), "no-store");
			return res.json();
		};
		const instance = crypto.randomUUID();
		const register = {
			action: "push",
			instance,
			events: "done,failed,request",
			token: randomBytes(32).toString("hex"),
		};
		const off = { action: "push", instance, events: "" };
		const test = { action: "pushTest", instance };
		const ask = (session: SessionId) =>
			agentAsks(
				server.host,
				session,
				Question,
				{ input: { question: "private question" }, why: "private reason" },
				context,
			);
		const send = async (session: SessionId) =>
			json(
				{ action: "send", session, conversation: "1", text: "private text", requestId: crypto.randomUUID() },
				admin.token,
			);
		const store = `${server.dataDir}/duo-mobile-push.json`;
		const observed = async () =>
			(await readFile(`${server.dataDir}/observed`, "utf8"))
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
		assert.equal((await post(register, "")).status, 401);
		assert.equal((await post(register, server.token(reader))).status, 403);
		assert.equal((await post(register, (await issue(reader, "other")).token)).status, 403);
		for (const malformed of [
			{ ...register, instance: instance.toUpperCase() },
			{ ...register, instance: "other" },
			{ ...register, events: "needs-you" },
			{ ...register, events: "done,done" },
			{ ...register, events: [] },
			{ ...register, events: "" },
			{ ...register, token: undefined },
			{ ...register, token: "f".repeat(513) },
			{ ...register, token: "A".repeat(64) },
			{ ...register, token: "a".repeat(63) },
			{ ...test, target: visible },
			{ ...test, token: register.token },
			{ ...register, person: by.person },
		])
			assert.equal((await post(malformed)).status, 400);
		assert.deepEqual(await json(test), { sent: false });
		const sessions = (await json({ action: "sessions" })) as { pushAvailable: boolean; sessions: { id: string }[] };
		assert.equal(sessions.pushAvailable, true);
		assert.deepEqual(
			sessions.sessions.map((s) => s.id),
			[visible],
		);
		await ask(visible);
		const enabled = { enabled: true, available: true };
		assert.deepEqual(await json(register), enabled);
		assert.deepEqual(await json({ ...register, events: "failed,request,done" }), enabled);
		assert.deepEqual(await json(test, other.token), { sent: false });
		assert.deepEqual(await json(test, admin.token), { sent: false });
		const disabled = { enabled: false, available: true };
		assert.deepEqual(await json(off, other.token), disabled);
		assert.deepEqual(await json(test), { sent: true });
		assert.equal((await post(test)).status, 429);
		assert.deepEqual(await json(off), disabled);
		assert.deepEqual(await json(test), { sent: false });
		assert.deepEqual(JSON.parse(await readFile(store, "utf8")), []);
		assert.deepEqual(await json(register), enabled);
		assert.equal((await post(test)).status, 429);
		assert.equal((await stat(store)).mode & 0o777, 0o600);
		const persisted = await readFile(store, "utf8");
		assert.ok(!persisted.includes(phone.token) && !persisted.includes("private"));
		assert.deepEqual(Object.keys(JSON.parse(persisted)[0]).sort(), [
			"events",
			"instance",
			"person",
			"signIn",
			"token",
		]);
		const request = await ask(visible);
		await ask(hidden);
		await Promise.all([send(hidden), send(visible)]);
		for (let i = 0; (await observed()).length < 3; i++) {
			assert.ok(i < 150, "waiting for answer and request pushes");
			await delay(200);
		}
		const alerts = await observed();
		assert.deepEqual(alerts, [
			{ instance, event: "test", target: "" },
			{ instance, event: "request", target: request },
			{ instance, event: "done", target: visible },
		]);
		assert.deepEqual(server.errors, []);
		server = await server.restart(context);
		assert.deepEqual(await json(test), { sent: true });
		await server.host.root(async (ctx) => (await ctx.get(MySignIns, {})).revoke({ signIn }, ctx), context, {
			principal: reader,
		});
		assert.equal((await post(test)).status, 401);
		await ask(visible);
		for (let i = 0; JSON.parse(await readFile(store, "utf8")).length; i++) {
			assert.ok(i < 100, "waiting for revoked subscription cleanup");
			await delay(200);
		}
		assert.deepEqual(await observed(), [...alerts, { instance, event: "test", target: "" }]);
		await writeFile(`${server.dataDir}/invalid`, "");
		assert.deepEqual(await json({ ...register, token: randomBytes(32).toString("hex") }, other.token), enabled);
		assert.deepEqual(await json(test, other.token), { sent: false });
		assert.deepEqual(JSON.parse(await readFile(store, "utf8")), []);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
