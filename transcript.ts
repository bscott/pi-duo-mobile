import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
// Export only on-screen text; never send raw entries, prompts, expanded mentions, tool arguments or reasoning.
export function transcript(items: readonly unknown[], details?: unknown) {
	const show = new Set(typeof details === "string" ? details.split(",") : []);
	const messages: { id: number; author: string; assistant: boolean; text: string; kind?: string }[] = [];
	for (const item of items) {
		const e = item as EntryRecord;
		const m = e.model?.[0];
		if (e.kind === "pi.assistant" && m?.role === "assistant") {
			const text = m.content
				.flatMap((p) => (p.type === "text" ? [p.text] : []))
				.join("")
				.trim();
			if (text) messages.push({ id: e.id, author: "Pi", assistant: true, text });
			if (show.has("calls")) {
				const names = m.content.flatMap((part) => (part.type === "toolCall" ? [part.name] : []));
				if (names.length)
					messages.push({
						id: e.id,
						kind: "calls",
						author: names.length === 1 ? "Tool call" : `${names.length} tool calls`,
						assistant: true,
						text: names.join(" · "),
					});
			}
			if (show.has("usage") && m.usage) {
				const u = m.usage;
				const tokens = u.totalTokens || u.input + u.output + u.cacheRead + u.cacheWrite;
				messages.push({
					id: e.id,
					kind: "usage",
					author: m.model,
					assistant: true,
					text: `${tokens.toLocaleString("en-US")} tokens`,
				});
			}
		} else if (e.kind === "pi.tool-result" && m?.role === "toolResult" && show.has("results")) {
			messages.push({
				id: e.id,
				kind: "results",
				author: m.isError ? "Failed" : "Completed",
				assistant: true,
				text: m.toolName,
			});
		} else if ((e.kind === "pi.compaction" || e.kind === "pi.reset") && show.has("context")) {
			messages.push({
				id: e.id,
				kind: "context",
				author: "Context",
				assistant: true,
				text: e.kind === "pi.compaction" ? "Conversation compacted" : "Conversation handed off",
			});
		} else if (e.kind === INPUT_ENTRY && m?.role === "user" && typeof m.content !== "string") {
			const author = inputAuthor(e);
			if (author?.kind !== "person") continue;
			const text = saidParts(m.content, e)
				.flatMap((p) => (p.type === "text" ? [p.text] : []))
				.join("\n")
				.trim();
			if (text) messages.push({ id: e.id, author: author.name, assistant: false, text });
		}
	}
	return messages;
}

// A queued input is not yet an entry. Only show the caller's own pending words.
// Negative IDs keep them distinct from positive entry IDs even on the first Duo build.
export function pendingInputs(doc: unknown, person: string) {
	type Pending = { id: number; mode: string; entry?: { kind: string; data?: unknown }; content?: unknown };
	const inbox = doc as { items?: Pending[] } | undefined;
	return (inbox?.items ?? []).flatMap(({ id, mode, entry, content }) => {
		if ((mode !== "followUp" && mode !== "steer") || entry?.kind !== INPUT_ENTRY || !Array.isArray(content))
			return [];
		const author = inputAuthor(entry);
		if (author?.kind !== "person" || author.person !== person) return [];
		const text = saidParts(content, entry)
			.flatMap((p) => (p.type === "text" ? [p.text] : []))
			.join("\n")
			.trim();
		return text ? [{ id: -1 - id, author: "You · Queued", assistant: false, text, queued: true }] : [];
	});
}
