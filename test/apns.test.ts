import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID, verify } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { sensitiveHeaders } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { loadProvider, provider } from "../apns.ts";

const config = { teamId: "TESTTEAM01", keyId: "EXAMPLE123", topic: "invalid.example.duo" };
const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const message = {
	token: randomBytes(32).toString("hex"),
	instance: randomUUID(),
	event: "done" as const,
	target: randomUUID(),
};

it("signs an alert for the configured production topic, reuses auth and includes no extra data", async () => {
	let calls = 0;
	let auth = "";
	const p = provider(config, privateKey, async (headers, body, signal) => {
		assert.ok(!signal.aborted);
		assert.equal(headers[":method"], "POST");
		assert.equal(headers[":path"], `/3/device/${message.token}`);
		assert.equal(headers["apns-push-type"], "alert");
		assert.equal(headers["apns-topic"], config.topic);
		assert.ok(Number(headers["apns-expiration"]) > Date.now() / 1000);
		assert.deepEqual(Reflect.get(headers, sensitiveHeaders), ["authorization", ":path"]);
		const bearer = String(headers.authorization);
		if (calls) assert.equal(bearer, auth);
		auth = bearer;
		assert.ok(bearer.startsWith("bearer "));
		const [head, payload, sig] = bearer.slice(7).split(".");
		assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { alg: "ES256", kid: config.keyId });
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
		assert.equal(claims.iss, config.teamId);
		assert.ok(Math.abs(Date.now() / 1000 - claims.iat) < 10);
		assert.ok(
			verify(
				"sha256",
				Buffer.from(`${head}.${payload}`),
				{ key: publicKey, dsaEncoding: "ieee-p1363" },
				Buffer.from(sig, "base64url"),
			),
		);
		assert.ok(!body.includes("sensitive") && !body.includes(message.token));
		const push = JSON.parse(body);
		assert.deepEqual(Object.keys(push).sort(), ["aps", "event", "instance", "target"]);
		assert.equal(push.instance, message.instance);
		assert.equal(push.aps.sound, "default");
		assert.ok(push.aps.alert.body && push.aps.alert.title);
		if (push.event !== "test") assert.equal(String(headers["apns-collapse-id"]).length, 64);
		calls++;
		return { status: 200 };
	});
	for (const event of ["done", "failed", "request", "test"] as const) {
		const item = {
			...message,
			event,
			target: event === "test" ? "" : message.target,
			text: "sensitive",
			origin: "sensitive",
		};
		assert.equal(await p.send(item), "accepted");
	}
	assert.equal(calls, 4);
});
it("does not send malformed or cancelled messages; distinguishes stale devices from provider errors", async () => {
	let calls = 0;
	let reply = { status: 400, reason: "BadDeviceToken" };
	const p = provider(config, privateKey, async () => {
		calls++;
		return reply;
	});
	assert.equal(await p.send({ ...message, token: "bad/token" }), "error");
	assert.equal(await p.send({ ...message, event: "request", target: "../test" }), "error");
	assert.equal(await p.send(message, AbortSignal.abort()), "error");
	assert.equal(calls, 0);
	assert.equal(await p.send(message), "invalid");
	reply = { status: 410, reason: "Unregistered" };
	assert.equal(await p.send(message), "invalid");
	reply = { status: 403, reason: "InvalidProviderToken" };
	assert.equal(await p.send(message), "error");
	reply = { status: 503, reason: "ServiceUnavailable" };
	assert.equal(await p.send(message), "retry");
});
it("is off by default and rejects exposed, linked or malformed key material", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "apns-"));
	t.after(() => rm(dir, { force: true, recursive: true }));
	assert.equal(await loadProvider(dir), undefined);
	const files = join(dir, "duo-apns");
	await mkdir(files, { mode: 0o700 });
	await writeFile(join(files, "provider.json"), JSON.stringify(config), { mode: 0o600 });
	const path = join(files, "key.p8");
	await writeFile(path, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
	assert.ok(await loadProvider(dir));
	await chmod(path, 0o644);
	assert.equal(await loadProvider(dir), undefined);
	await rm(path);
	await symlink("provider.json", path);
	assert.equal(await loadProvider(dir), undefined);
	await rm(path);
	await writeFile(path, "not a key", { mode: 0o600 });
	assert.equal(await loadProvider(dir), undefined);
});
