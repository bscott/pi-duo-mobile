import { type Ctx, type RequestId, RequestInbox, type RequestView, type SessionId } from "@earendil-works/pi-roam/v1";

// These are invitations to review, not action capabilities. No request content,
// credentials, suggested inputs, participant data or answers leave the Inbox.
export function prompt(row: RequestView, session: SessionId, key: string) {
	const ref = row.conversation;
	if (
		!row.canAnswer ||
		!row.available ||
		row.outcome ||
		row.youAnswered ||
		row.youDeclined ||
		ref?.session !== session ||
		ref.key !== key ||
		!ref.entry ||
		!/^[1-9]\d*$/.test(ref.entry) ||
		!Number.isSafeInteger(Number(ref.entry))
	)
		return undefined;
	return { id: row.request, kind: category(row) };
}
export function category(row: RequestView) {
	const input = row.input;
	const provider =
		input &&
		typeof input === "object" &&
		!Array.isArray(input) &&
		typeof input.kind === "string" &&
		input.kind.startsWith("pi.providers.");
	const kind =
		row.type === "pi.things.thing"
			? provider
				? "provider"
				: "make"
			: row.type === "pi.things.question"
				? "question"
				: "review";
	return kind;
}

export async function prompts(session: SessionId, key: string, ctx: Ctx) {
	const inbox = await ctx.get(RequestInbox, {});
	const result = [];
	let after: RequestId | undefined;
	// Bound scans of busy Inboxes; newest first, independently of chat pagination.
	for (let n = 0; n < 4; n++) {
		const page = await inbox.actionablePage({ limit: 25, ...(after ? { after } : {}) }, ctx);
		for (const row of page.rows) {
			const item = prompt(row, session, key);
			if (item) result.push(item);
		}
		if (!page.next) break;
		after = page.next;
	}
	return result;
}
