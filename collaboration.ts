import { type Ctx, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { ControlPlugins } from "@earendil-works/pi-roam/v1/control";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, SessionHere } from "@earendil-works/pi-roam/v1/sessions";
import { registry } from "./activity.ts";

// Optional session panes. Return only stable identifiers known to the app, never
// installation paths, inventory, configuration, URLs or client-supplied tokens.
const supported = new Set([
	"bscott.actions",
	"bscott.arena",
	"bscott.artifacts",
	"bscott.automations",
	"bscott.checkpoints",
	"bscott.github",
	"bscott.mission-control",
	"bscott.review-guide",
	"bscott.sidechat",
]);
export function available(rows: readonly { manifest: { name: string } | null; state: { kind: string } }[]) {
	return [
		...new Set(
			rows.flatMap((r) =>
				r.state.kind === "loaded" && r.manifest && supported.has(r.manifest.name) ? [r.manifest.name] : [],
			),
		),
	].sort();
}
export async function sessionPlugins(ctx: Ctx) {
	const view = await ctx.get(ControlPlugins, {});
	if (!view.plugins) return [];
	const { rows } = await until(view.plugins, () => true, ctx);
	return available(rows);
}
export async function collaboration(target: { session: SessionId; conversation: ConversationKey }, ctx: Ctx) {
	if (ctx.principal?.kind !== "person") throw Error("No person");
	const person = ctx.principal.person;
	const agent = await registry(target.session, ctx);
	if (!agent.main || (await until(agent.main, () => true, ctx)) !== target.conversation)
		throw Error("Main conversation required");
	const thread = await ctx.get(AgentConversation, target);
	if (!thread.view || !thread.entries || !(await until(thread.view, () => true, ctx))) throw Error("Not available");
	return {
		thread,
		async here() {
			const here = await ctx.get(SessionHere, { session: target.session });
			const { rows } = await until(here.list, () => true, ctx);
			return {
				send: !!thread.submit,
				people: rows.slice(0, 100).map((p) => ({ name: p.name, me: p.person === person })),
				count: rows.length,
			};
		},
	};
}
