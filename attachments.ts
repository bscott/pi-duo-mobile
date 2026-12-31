import {
	type Ctx,
	checkValue,
	idOf,
	isChordError,
	obj,
	PLACED_PATH_PATTERN,
	type SessionId,
	str,
	ThingsList,
	until,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { FileName, Files } from "@earendil-works/pi-roam/v1/files";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { defineMentionType, type MentionPart, mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";

// pi.files' documented wire type. Its worker owns expansion and checks agent access, just as for web sends.
const FileMention = defineMentionType(
	"pi.files.file",
	obj({
		machine: str<MachineId>({ min: 1, max: 200, pattern: "^(?!\\.\\.?$)[^/\\\\?#%\\s]+$" }),
		path: str({ min: 1, max: 4096, pattern: PLACED_PATH_PATTERN }),
	}),
);
const MiB = 1024 * 1024;
const lifetime = 30 * 60 * 1000;
export const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

type Target = { session: SessionId; conversation: ConversationKey };
type Upload = { name: string; size: number };
type Handle = Upload & Target & { person: string; signIn: string; machine: MachineId; path: string; expires: number };

export function uploadInfo(name: unknown, size: unknown): Upload | undefined {
	if (
		typeof name !== "string" ||
		checkValue(FileName, name) !== undefined ||
		name.trim() !== name ||
		/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}:]/u.test(name) ||
		new TextEncoder().encode(name).length > 120 ||
		typeof size !== "string" ||
		!/^[1-9]\d{0,7}$/.test(size) ||
		Number(size) > 16 * MiB
	)
		return;
	return { name, size: Number(size) };
}

export function attachmentIds(raw: unknown): string[] | undefined {
	if (typeof raw !== "string" || raw.length > 512) return;
	try {
		const ids: unknown = JSON.parse(raw);
		if (
			Array.isArray(ids) &&
			ids.length >= 1 &&
			ids.length <= 6 &&
			ids.every((id) => typeof id === "string" && uuid.test(id)) &&
			new Set(ids).size === ids.length
		)
			return ids;
	} catch {
		/* Not a JSON array. */
	}
	return undefined;
}

// Match the web composer's ConversationStart: main uses the session location;
// other conversations inherit the main choice unless they have a choice of their own.
// Without a location refuse rather than silently putting a file on another device.
async function machineOf({ session, conversation }: Target, ctx: Ctx) {
	const list = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "here" });
	const row = (await until(list.list, () => true, ctx)).rows.find((r) => r.from === null && r.letIn && r.available);
	const thing = row && idOf(AgentKind, row);
	if (!thing) throw Error("No session agent");
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing });
	const { rows } = await until(agent.settings, () => true, ctx);
	const main = agent.main.value;
	if (!main) throw Error("No main conversation");
	const choice = (key: ConversationKey) => rows.find((r) => r.conversation === key)?.location;
	const local = choice(conversation);
	const chosen = local === undefined ? choice(main) : local;
	const machine = (conversation === main ? agent.location.value : (chosen ?? agent.location.value))?.machine;
	if (!machine) throw Error("No machine");
	return machine;
}

function caller(ctx: Ctx) {
	const principal = ctx.principal;
	if (
		principal?.kind !== "person" ||
		typeof principal.person !== "string" ||
		typeof principal.signIn !== "string" ||
		!principal.signIn
	)
		throw Error("No sign-in");
	return { person: principal.person, signIn: principal.signIn };
}

// One bounded table per running server facet. Never keep URLs or bearers. Only Files supplies paths.
export class Attachments {
	readonly #handles = new Map<string, Handle>();

	private full(signIn: string, now: number) {
		let mine = 0;
		for (const [id, handle] of this.#handles) {
			if (handle.expires <= now) this.#handles.delete(id);
			else if (handle.signIn === signIn) mine++;
		}
		return mine >= 96 || this.#handles.size >= 1024;
	}

	async attach(target: Target, upload: Upload, ctx: Ctx) {
		const { person, signIn } = caller(ctx);
		if (this.full(signIn, Date.now())) return 429;
		const machine = await machineOf(target, ctx);
		const files = await ctx.get(Files, { workspace: target.session, machine });
		const { url, path } = await files.attach({ name: upload.name }, ctx);
		if (
			!url.startsWith(`/x/pi.files/upload/${target.session}/`) ||
			!url.includes("?") ||
			checkValue(FileMention.subject, { machine, path }) !== undefined
		)
			throw Error("Invalid upload target");
		const now = Date.now();
		if (this.full(signIn, now)) return 429;
		const id = crypto.randomUUID();
		this.#handles.set(id, { ...target, ...upload, machine, path, person, signIn, expires: now + lifetime });
		return { id, url };
	}

	async parts(target: Target, ids: string[], text: string, ctx: Ctx) {
		const { person, signIn } = caller(ctx);
		const handles: Handle[] = [];
		for (const id of ids) {
			const h = this.#handles.get(id);
			if (!h || h.expires <= Date.now()) return 410;
			if (
				h.person !== person ||
				h.signIn !== signIn ||
				h.session !== target.session ||
				h.conversation !== target.conversation
			)
				throw Error("Unavailable attachment");
			handles.push(h);
		}
		if (handles.reduce((n, h) => n + h.size, 0) > 32 * MiB) return 413;
		const machine = await machineOf(target, ctx);
		const files = await ctx.get(Files, { workspace: target.session, machine });
		const parts: (string | MentionPart)[] = text ? [text, "\n"] : [];
		for (const [i, { machine: issuedOn, path, name, size }] of handles.entries()) {
			if (machine !== issuedOn) return 410;
			try {
				const entry = await files.info({ path }, ctx);
				if (entry.kind !== "file" || entry.path !== path || entry.size !== size) return 410;
			} catch (error) {
				if (isChordError(error) && error.code === "invalid") return 410;
				throw error;
			}
			if (i) parts.push(" ");
			parts.push(mentionPart(FileMention, { machine, path }, name));
		}
		// Keep the handles for a lost response. Pi deduplicates by sender, conversation and requestId.
		return parts;
	}
}
