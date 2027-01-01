// Outbound only. None of the endpoint, key, topic, headers or alert copy come from a client.
import { createHash, createPrivateKey, type KeyObject, sign } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { type ClientHttp2Session, connect, type OutgoingHttpHeaders, sensitiveHeaders } from "node:http2";
import { join } from "node:path";

const alerts = {
	done: ["Agent finished", "A new answer is ready in Pi Duo."],
	failed: ["Agent stopped with an error", "Open Pi Duo to check the session."],
	request: ["Your input is needed", "Review a pending approval or question in Pi."],
	test: ["Pi Duo", "Test notification received."],
} as const;
type Notification = { token: string; instance: string; event: keyof typeof alerts; target: string };
type Result = "accepted" | "invalid" | "retry" | "error";
export interface PushProvider {
	send(notification: Notification, signal?: AbortSignal): Promise<Result>;
}

// Keep the connection warm across short bursts. No redirects, proxies or arbitrary hosts.
function production() {
	let client: ClientHttp2Session | undefined;
	return (headers: OutgoingHttpHeaders, body: string, signal: AbortSignal) =>
		new Promise<{ status: number; reason?: string }>((resolve, reject) => {
			if (!client || client.closed || client.destroyed) {
				const socket = connect("https://api.push.apple.com", { minVersion: "TLSv1.2", rejectUnauthorized: true });
				client = socket;
				socket.on("error", () => socket.destroy());
				socket.once("goaway", () => socket.close());
				socket.setTimeout(90_000, () => socket.close());
				socket.unref();
			}
			const connection = client;
			const req = connection.request(headers, { signal });
			let status = 0;
			let data = "";
			req.on("response", (h) => {
				status = Number(h[":status"]);
			});
			req.setEncoding("utf8");
			req.on("data", (chunk: string) => {
				data += chunk;
				if (data.length > 4096) req.destroy(new Error("APNs reply too large"));
			});
			req.once("error", () => reject(new Error("APNs stream error")));
			req.once("close", () => reject(new Error("APNs stream closed")));
			req.once("end", () => {
				if (!status || req.rstCode || signal.aborted) {
					reject(new Error("APNs disconnected"));
					return;
				}
				let reason: string | undefined;
				try {
					reason = JSON.parse(data).reason;
				} catch {
					/* Successful replies have no body. */
				}
				resolve({ status, reason });
			});
			req.end(body);
		});
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function encoded(value: object) {
	return Buffer.from(JSON.stringify(value)).toString("base64url");
}
export function provider(
	config: { keyId: string; teamId: string; topic: string },
	key: KeyObject,
	send = production(),
): PushProvider {
	const { keyId, teamId, topic } = config;
	if (
		typeof keyId !== "string" ||
		typeof teamId !== "string" ||
		typeof topic !== "string" ||
		!/^[A-Z0-9]{10}$/.test(keyId) ||
		!/^[A-Z0-9]{10}$/.test(teamId) ||
		!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(topic) ||
		topic.length > 255 ||
		key.asymmetricKeyType !== "ec" ||
		key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
	)
		throw new Error("Invalid APNs configuration");
	let issued = 0;
	let auth = "";
	function authorization() {
		const now = Math.floor(Date.now() / 1000);
		if (!auth || issued + 2700 <= now || issued > now) {
			const claims = `${encoded({ alg: "ES256", kid: keyId })}.${encoded({ iss: teamId, iat: now })}`;
			const signature = sign("sha256", Buffer.from(claims), { key, dsaEncoding: "ieee-p1363" });
			auth = `bearer ${claims}.${signature.toString("base64url")}`;
			issued = now;
		}
		return auth;
	}
	return {
		async send({ token, instance, event, target }, signal) {
			if (
				signal?.aborted ||
				!/^(?:[a-f0-9]{2}){16,256}$/.test(token) ||
				!uuid.test(instance) ||
				!Object.hasOwn(alerts, event)
			)
				return "error";
			if (
				event === "test"
					? target !== ""
					: event === "request"
						? !target ||
							target === "." ||
							target === ".." ||
							/[\p{Cc}/\\]/u.test(target) ||
							Buffer.byteLength(target) > 512
						: !uuid.test(target)
			)
				return "error";
			const [title, body] = alerts[event];
			// Whitelist just the routing fields. Never send session names, request inputs, replies or origins.
			const payload = JSON.stringify({ aps: { alert: { title, body }, sound: "default" }, instance, event, target });
			if (Buffer.byteLength(payload) > 4096) return "error";
			const timeout = AbortSignal.timeout(10_000);
			try {
				const h: OutgoingHttpHeaders = {
					":method": "POST",
					":path": `/3/device/${token}`,
					authorization: authorization(),
					"apns-topic": topic,
					"apns-push-type": "alert",
					"apns-priority": "10",
					"apns-expiration": String(Math.floor(Date.now() / 1000) + (event === "test" ? 60 : 600)),
					"content-type": "application/json",
					[sensitiveHeaders]: ["authorization", ":path"],
				};
				if (event !== "test")
					h["apns-collapse-id"] = createHash("sha256").update(`${instance}:${event}:${target}`).digest("hex");
				const { status, reason } = await send(h, payload, signal ? AbortSignal.any([timeout, signal]) : timeout);
				if (status === 200) return "accepted";
				if (
					status === 410 ||
					(status === 400 && (reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic"))
				)
					return "invalid";
				if (status === 429 || status >= 500) return "retry";
				return "error";
			} catch {
				return signal?.aborted ? "error" : "retry";
			}
		},
	};
}

async function privateFile(path: string) {
	const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const s = await file.stat();
		if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || s.mode & 0o077 || s.size > 4096)
			throw new Error("Not a private file");
		return await file.readFile();
	} finally {
		await file.close();
	}
}
export async function loadProvider(dataDir: string): Promise<PushProvider | undefined> {
	const dir = join(dataDir, "duo-apns");
	try {
		const s = await lstat(dir);
		if (!s.isDirectory() || s.uid !== process.getuid?.() || s.mode & 0o077) return;
		const config = JSON.parse((await privateFile(join(dir, "provider.json"))).toString("utf8"));
		const bytes = await privateFile(join(dir, "key.p8"));
		try {
			return provider(config, createPrivateKey(bytes));
		} finally {
			bytes.fill(0);
		}
	} catch {
		return undefined;
	}
}
