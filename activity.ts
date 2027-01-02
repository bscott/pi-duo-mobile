import {
	type Ctx,
	type PiRoamPrincipal,
	type RequestId,
	RequestInbox,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, type SubagentRow } from "@earendil-works/pi-roam/v1/sessions";
import { category } from "./requests.ts";

export async function badge(ctx: Ctx) {
	return (await ctx.get(RequestInbox, {})).count({}, ctx);
}

// Keep the server's actionable membership, ordering and opaque cursor. Never
// serialize an entire row (input, answers, rationale, participants, tool refs).
export async function inboxPage(args: Record<string, unknown>, ctx: Ctx) {
	const { section, after } = args;
	if (section !== "actionable" && section !== "open" && section !== "closed") return 400;
	if (Object.keys(args).some((k) => !["action", "section", "after"].includes(k))) return 400;
	if (after !== undefined && (typeof after !== "string" || !after || after.length > 1024)) return 400;
	const inbox = await ctx.get(RequestInbox, {});
	const query = { limit: 25, ...(after ? { after: after as RequestId } : {}) };
	const page =
		section === "actionable"
			? await inbox.actionablePage(query, ctx)
			: await inbox.page({ ...query, closed: section === "closed" }, ctx);
	return {
		rows: page.rows.map((row) => ({
			id: row.request,
			kind: category(row),
			place: row.place,
			raised: row.raisedAt,
			state:
				row.outcome?.kind ??
				(row.youAnswered
					? "answered"
					: row.youDeclined
						? "declined"
						: !row.available
							? "unavailable"
							: row.canAnswer
								? "actionable"
								: "waiting"),
		})),
		next: page.next ?? null,
	};
}

export async function registry(session: SessionId, ctx: Ctx) {
	if (ctx.principal?.kind !== "person") throw Error("Person required");
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(ctx.principal as PiRoamPrincipal) });
	const answer = await until(access.answer, () => true, ctx);
	if (!answer) throw Error("Not available");
	return await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
}
export function agentRow(row: SubagentRow) {
	return {
		conversation: row.conversation,
		name: row.name,
		state: row.run.kind,
		updated: row.lastActivityAt,
		forked: row.forked,
		model: row.model?.model ?? null,
	};
}
export async function agentBadge(session: SessionId, ctx: Ctx) {
	const agent = await registry(session, ctx);
	const { rows } = await until(agent.subagents, () => true, ctx);
	return { total: rows.length, busy: rows.filter((r) => r.run.kind === "busy").length };
}
export async function agents(session: SessionId, ctx: Ctx) {
	const agent = await registry(session, ctx);
	const [live, archived] = await Promise.all([
		until(agent.subagents, () => true, ctx),
		until(agent.archivedSubagents, () => true, ctx),
	]);
	return { active: live.rows.map(agentRow), archived: archived.rows.map(agentRow) };
}
