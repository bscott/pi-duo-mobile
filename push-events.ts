import { type Ctx, RequestInbox } from "@earendil-works/pi-roam/v1";
import type { SessionSummary } from "@earendil-works/pi-roam/v1/sessions";

export type Event = "done" | "failed" | "request";
export type Alert = { event: Event; target: string };
export type ReadSessions = (ctx: Ctx) => Promise<
	{
		id: string;
		touchedAt: number;
		summary: Pick<SessionSummary, "run" | "answeredAt"> | null;
	}[]
>;

// Keep only a short-lived comparison window. No titles, text, reasons or question details.
export type Snapshot = {
	at: number;
	sessions: Map<string, { answeredAt: number; failed: boolean; touchedAt: number }>;
	requests: Map<string, number>;
};

export async function snapshot(ctx: Ctx, events: Event[], read: ReadSessions): Promise<Snapshot> {
	const result: Snapshot = { at: Date.now(), sessions: new Map(), requests: new Map() };
	if (events.includes("done") || events.includes("failed")) {
		for (const { id, summary, touchedAt } of await read(ctx)) {
			if (summary)
				result.sessions.set(id, { answeredAt: summary.answeredAt, failed: summary.run === "failed", touchedAt });
		}
	}
	if (events.includes("request")) {
		const inbox = await ctx.get(RequestInbox, {});
		// Newest first. Only a burst bigger than our delivery limit can overflow one page between polls.
		const { rows } = await inbox.actionablePage({ limit: 25 }, ctx);
		for (const row of rows) {
			if (row.canAnswer && row.available && !row.outcome && !row.youAnswered && !row.youDeclined)
				result.requests.set(row.request, row.raisedAt);
		}
	}
	return result;
}

export function changes(events: Event[], before: Snapshot | undefined, now: Snapshot): Alert[] {
	const alerts: Alert[] = [];
	// Start, restart, or a long gap (e.g. the Pi asleep): establish a baseline without replaying history.
	if (!before || now.at - before.at > 60_000 || now.at < before.at) return alerts;
	if (events.includes("request")) {
		for (const [target, at] of now.requests) {
			if (!before.requests.has(target) && at > before.at) alerts.push({ event: "request", target });
		}
	}
	for (const [target, row] of now.sessions) {
		const old = before.sessions.get(target);
		// Worker clocks can differ. Compare a known session's answer with its own previous answer.
		// For rows newly in view require a fresh timestamp, not a grant change or a list reshuffle.
		if (!row.failed && events.includes("done") && row.answeredAt > (old?.answeredAt ?? before.at))
			alerts.push({ event: "done", target });
		if (
			events.includes("failed") &&
			row.failed &&
			(old ? !old.failed || row.answeredAt > old.answeredAt : row.touchedAt > before.at)
		)
			alerts.push({ event: "failed", target });
	}
	return alerts;
}
