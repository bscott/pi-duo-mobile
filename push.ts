import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	awaitWithContext,
	type Context,
	type Ctx,
	type PersonId,
	type SignInId,
	sleep,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { MySignIns } from "@earendil-works/pi-roam/v1/sign-in";
import type { PushProvider } from "./apns.ts";
import { uuid } from "./attachments.ts";
import { type Alert, changes, type Event, type ReadSessions, type Snapshot, snapshot } from "./push-events.ts";

const maxDevices = 64;
type Owner = { person: PersonId; signIn: SignInId };
type Registration = Owner & { instance: string; events: Event[]; token: string };
type Device = { registration: Registration; stop: AbortController; last?: Snapshot };
type Reply = { enabled: boolean; available: boolean } | { sent: boolean } | 400 | 403 | 409 | 429 | 503;

function validInstance(value: unknown): value is string {
	return typeof value === "string" && uuid.test(value) && value === value.toLowerCase();
}
function validToken(value: unknown): value is string {
	return typeof value === "string" && /^(?:[a-f0-9]{2}){16,256}$/.test(value);
}
function validEvents(values: unknown): values is Event[] {
	return (
		Array.isArray(values) &&
		values.length > 0 &&
		values.length <= 3 &&
		new Set(values).size === values.length &&
		values.every((v) => v === "done" || v === "failed" || v === "request")
	);
}
function key({ person, signIn }: Owner, instance: string) {
	return JSON.stringify([person, signIn, instance]);
}

// Device-link sign-ins only. Read every page if necessary; never use a server sign-in store or retain a bearer.
async function linked(ctx: Ctx, signIn: SignInId) {
	const mine = await ctx.get(MySignIns, {});
	const watch = await mine.list.watch(ctx);
	watch.start(async () => {});
	try {
		for (;;) {
			const { rows, moreAfter } = watch.value;
			const row = rows.find((r) => r.signIn === signIn);
			if (row) return row.provider === "link" && row.kind === "browser";
			if (!moreAfter) return false;
			await mine.more(ctx);
			if (watch.value.rows.length <= rows.length) throw Error("Incomplete sign-in list");
		}
	} finally {
		await watch.stop();
	}
}

// Sliding windows shared across instance changes, unsubscribe/re-register and token rotation.
class Limit {
	#uses: { person: string; device: string; at: number }[] = [];
	readonly perPerson: number;
	readonly perToken: number;
	readonly total: number;
	constructor(perPerson: number, perToken: number, total: number) {
		this.perPerson = perPerson;
		this.perToken = perToken;
		this.total = total;
	}
	take({ person, token }: Registration) {
		const at = Date.now();
		const device = createHash("sha256").update(token).digest("hex");
		this.#uses = this.#uses.filter((u) => u.at > at - 60_000);
		if (
			this.#uses.length >= this.total ||
			this.#uses.filter((u) => u.person === person).length >= this.perPerson ||
			this.#uses.filter((u) => u.device === device).length >= this.perToken
		)
			return false;
		this.#uses.push({ person, device, at });
		return true;
	}
}

export class Push {
	readonly #devices = new Map<string, Device>();
	readonly #edits = new Limit(20, 20, 240);
	readonly #tests = new Limit(2, 1, 30);
	readonly #alerts = new Limit(32, 8, 120);
	readonly #ready = Promise.withResolvers<void>();
	readonly #pending = new Map<string, Registration>();
	readonly #read: ReadSessions;
	#start = Promise.withResolvers<void>();
	#file = "";
	#provider?: PushProvider;

	constructor(read: ReadSessions) {
		this.#read = read;
	}
	private get available() {
		return this.#provider !== undefined;
	}

	async ready(ctx: Context) {
		await awaitWithContext(this.#ready.promise, ctx);
		return this.available;
	}

	// A single facet owns a tiny bounded file in the Pi's private data directory. Atomic replacement
	// without yielding: concurrent opt-outs, token refreshes and invalidations cannot lose a write.
	#save() {
		const temp = `${this.#file}.${randomUUID()}`;
		try {
			const rows = [...this.#devices.values()].map((d) => d.registration);
			writeFileSync(temp, JSON.stringify(rows), { flag: "wx", mode: 0o600 });
			renameSync(temp, this.#file);
			return true;
		} catch {
			// Fail closed. Do not report an opt-out as persisted or log the contents of a broken file.
			this.#provider = undefined;
			this.#file = "";
			for (const d of this.#devices.values()) d.stop.abort();
			rmSync(temp, { force: true });
			return false;
		}
	}

	#restore(file: string) {
		let data: unknown;
		try {
			const s = lstatSync(file);
			if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || s.mode & 0o077 || s.size > 131_072) return;
			data = JSON.parse(readFileSync(file, "utf8"));
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") return;
			data = [];
		}
		if (!Array.isArray(data) || data.length > maxDevices) return;
		for (const row of data) {
			if (
				!row ||
				typeof row.person !== "string" ||
				!row.person ||
				typeof row.signIn !== "string" ||
				!row.signIn ||
				!validInstance(row.instance) ||
				!validToken(row.token) ||
				!validEvents(row.events)
			)
				return;
			const { person, signIn, instance, events, token } = row;
			this.#devices.set(key(row, instance), {
				registration: { person, signIn, instance, events, token },
				stop: new AbortController(),
			});
		}
		this.#file = file;
	}

	#remove(device: Device) {
		const r = device.registration;
		const id = key(r, r.instance);
		if (this.#devices.get(id) !== device) return true;
		device.stop.abort();
		this.#devices.delete(id);
		return this.#save();
	}

	async action(args: Record<string, unknown>, ctx: Ctx): Promise<Reply> {
		const by = ctx.principal;
		if (
			by?.kind !== "person" ||
			typeof by.person !== "string" ||
			!by.person ||
			typeof by.signIn !== "string" ||
			!by.signIn
		)
			return 403;
		const owner = { person: by.person as PersonId, signIn: by.signIn as SignInId };
		const { action, instance, token } = args;
		if (!validInstance(instance)) return 400;
		const id = key(owner, instance);
		await this.ready(ctx);
		const device = this.#devices.get(id);
		if (action === "pushTest") {
			if (Object.keys(args).length !== 2) return 400;
			if (!device || !this.available) return { sent: false };
			if (!(await linked(ctx, owner.signIn))) return 403;
			if (!this.#tests.take(device.registration)) return 429;
			return { sent: await this.#send(device, { event: "test", target: "" }, ctx) };
		}
		if (action !== "push" || typeof args.events !== "string") return 400;
		if (args.events === "") {
			if (Object.keys(args).length !== 3) return 400;
			if (!this.#file) return 503;
			this.#pending.delete(id);
			if (device && !this.#remove(device)) return 503;
			return { enabled: false, available: this.available };
		}
		const events = args.events.split(",");
		if (Object.keys(args).length !== 4 || !validToken(token) || !validEvents(events)) return 400;
		if (!this.available) return { enabled: false, available: false };
		const registration = { ...owner, instance, events: events.sort(), token };
		const old = device?.registration;
		if (old?.token === token && old.events.join() === events.join()) {
			this.#pending.delete(id);
			return { enabled: true, available: true };
		}
		if (!this.#edits.take(registration)) return 429;
		// An opt-out or replacement that arrives while we read the initial baseline wins.
		this.#pending.set(id, registration);
		try {
			if (!(await linked(ctx, owner.signIn))) return 403;
			const last = await snapshot(ctx, events, this.#read);
			ctx.abortSignal?.throwIfAborted();
			if (this.#pending.get(id) !== registration) return 409;
			if (!this.available) return 503;
			const others = [...this.#devices.values()].filter((d) => d !== device);
			if (others.length >= maxDevices || others.filter((d) => d.registration.person === owner.person).length >= 4)
				return 429;
			if (others.some((d) => d.registration.token === token)) return 409;
			device?.stop.abort();
			this.#devices.set(id, { registration, stop: new AbortController(), last });
			if (!this.#save()) return 503;
			this.#start.resolve();
			return { enabled: true, available: true };
		} finally {
			if (this.#pending.get(id) === registration) this.#pending.delete(id);
		}
	}

	async #send(device: Device, alert: Alert | { event: "test"; target: "" }, ctx: Context) {
		const signal = device.stop.signal;
		if (!this.#provider || signal.aborted || ctx.abortSignal?.aborted) return false;
		const { token, instance } = device.registration;
		const outcome = await this.#provider
			.send({ token, instance, ...alert }, ctx.abortSignal ? AbortSignal.any([signal, ctx.abortSignal]) : signal)
			.catch(() => "error");
		if (outcome === "invalid" && !ctx.abortSignal?.aborted) this.#remove(device);
		return outcome === "accepted";
	}

	async #poll(device: Device, ctx: Ctx) {
		const { events, signIn } = device.registration;
		if (!(await linked(ctx, signIn))) return this.#remove(device);
		const now = await snapshot(ctx, events, this.#read);
		const alerts = changes(events, device.last, now);
		device.last = now;
		if (!alerts.length || device.stop.signal.aborted) return;
		if (!(await linked(ctx, signIn))) return this.#remove(device);
		// Advance before attempting delivery. Do not retry ambiguous failures or queue stale alerts.
		const sends = [];
		for (const alert of alerts) {
			if (!this.#alerts.take(device.registration)) break;
			sends.push(this.#send(device, alert, ctx));
		}
		await Promise.all(sends);
	}

	async live(dataDir: string, host: ServerRuntime["host"], provider: PushProvider | undefined, ctx: Context) {
		this.#restore(join(dataDir, "duo-mobile-push.json"));
		if (this.#file) this.#provider = provider;
		this.#ready.resolve();
		while (this.available && !ctx.abortSignal?.aborted) {
			if (!this.#devices.size) {
				this.#start = Promise.withResolvers<void>();
				await awaitWithContext(this.#start.promise, ctx);
			}
			// One pass at a time. Four independent lanes bound concurrent reads and avoid
			// head-of-line blocking when a single device is slow. Each APNs call also has its own deadline.
			const remaining = [...this.#devices.values()].values();
			const lane = async () => {
				for (const device of remaining) {
					if (ctx.abortSignal?.aborted || device.stop.signal.aborted) continue;
					const { person, signIn } = device.registration;
					const bound = withAbortSignal(AbortSignal.timeout(15_000), ctx);
					try {
						await host.root((own) => this.#poll(device, own), bound, {
							principal: { kind: "person", person, signIn, name: "" },
						});
					} catch {
						// No fallback to elevated reads. Re-baseline after lost access or interrupted reads.
						device.last = undefined;
					}
				}
			};
			await Promise.all(Array.from({ length: 4 }, lane));
			if (this.#devices.size) await sleep(10_000, ctx);
		}
	}
}
