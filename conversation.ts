import { type Ctx, NO_THING, type SessionId, ShareList, until } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type MentionPart, Mentions, mentionPart, PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionMention } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { transcript } from "./transcript.ts";

type Target = { session: SessionId; conversation: ConversationKey };
// Keep inclusive entry bounds on the server. A cursor advances over hidden
// entries too, even when the current page has no displayable messages.
export async function history(target: Target, args: Record<string, unknown>, ctx: Ctx) {
	const { before, query = "", around } = args;
	if (
		Object.keys(args).some((k) => !["action", "session", "conversation", "before", "query", "around"].includes(k)) ||
		typeof query !== "string" ||
		query.length > 200
	)
		return 400;
	for (const raw of [before, around])
		if (
			raw !== undefined &&
			(typeof raw !== "string" || !/^[1-9]\d{0,15}$/.test(raw) || !Number.isSafeInteger(Number(raw)))
		)
			return 400;
	if (around !== undefined && (before !== undefined || query)) return 400;
	const thread = await ctx.get(AgentConversation, target);
	if (!thread.entries) return 403;
	type ID = EntryRecord["id"];
	if (around !== undefined) {
		const id = Number(around) as ID;
		const left = await thread.entries({ maxEntry: id, limit: 20 }, ctx);
		const right = await thread.entries({ minEntry: id, order: "ascending", limit: 20 }, ctx);
		const messages = transcript([...left.items, ...right.items.filter((e) => (e as EntryRecord).id !== id)]);
		if (!messages.some((m) => m.id === id)) return 404;
		return { messages, next: null };
	}
	const term = query.trim().toLowerCase();
	const messages: ReturnType<typeof transcript> = [];
	let cursor = before === undefined ? undefined : (Number(before) as ID);
	for (let i = 0; i < (term ? 5 : 1); i++) {
		const page = await thread.entries({ ...(cursor ? { maxEntry: cursor } : {}), limit: 50 }, ctx);
		// This projection deliberately has no chat detail flags. Never match or
		// return tool data, reasoning, summaries, mention expansions or pending work.
		const rows = transcript(page.items);
		messages.push(...rows.filter((row) => !term || row.text.toLowerCase().includes(term)).reverse());
		const first = page.items[0] as EntryRecord | undefined;
		cursor = page.more && first && first.id > 1 ? ((first.id - 1) as ID) : undefined;
		if (!cursor || messages.length >= 25) break;
	}
	return { messages, next: cursor ? String(cursor) : null };
}

export type SessionLabels = () => Promise<{ id: string; title: string }[]>;
export async function references(target: Target, visible: SessionLabels, ctx: Ctx) {
	const choices: { kind: string; id: string; label: string; part: MentionPart }[] = [];
	const people = await ctx.get(ShareList, { workspace: target.session, thing: NO_THING });
	const { rows } = await until(people.list, () => true, ctx);
	for (const { party, name } of rows) {
		if (party.kind === "agent" && party.session === target.session)
			choices.push({ kind: "agent", id: party.session, label: "pi", part: mentionPart(PartyMention, party, "pi") });
		if (party.kind === "person" && name && name.length <= 200)
			choices.push({ kind: "person", id: party.person, label: name, part: mentionPart(PartyMention, party, name) });
	}
	for (const { id, title } of await visible()) {
		if (id === target.session || !title || title.length > 200) continue;
		choices.push({
			kind: "session",
			id,
			label: title,
			part: mentionPart(SessionMention, { session: id as SessionId }, title),
		});
	}
	return choices;
}
export async function resolveRefs(raw: unknown, target: Target, visible: SessionLabels, ctx: Ctx) {
	if (typeof raw !== "string" || raw.length > 20000) return 400;
	let selected: unknown;
	try {
		selected = JSON.parse(raw);
	} catch {
		return 400;
	}
	if (!Array.isArray(selected) || !selected.length || selected.length > 8) return 400;
	const choices = await references(target, visible, ctx);
	const parts: MentionPart[] = [];
	for (const ref of selected) {
		if (
			!ref ||
			typeof ref !== "object" ||
			Object.keys(ref).length !== 3 ||
			!["id", "kind", "label"].every((k) => typeof ref[k] === "string")
		)
			return 400;
		const found = choices.find((c) => c.kind === ref.kind && c.id === ref.id && c.label === ref.label);
		if (!found) return 409;
		if (parts.includes(found.part)) return 400;
		parts.push(found.part);
	}
	const checker = await ctx.get(Mentions, target);
	if (!checker.check) return 403;
	const states = await checker.check({ mentions: parts.map(({ type, subject }) => ({ type, subject })) }, ctx);
	if (states.length !== parts.length || states.some((s) => s !== "readable")) return 409;
	return parts;
}
