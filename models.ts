import type { JsonValue, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { type Ctx, checkValue, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type ModelProvider, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, type InterfaceHolder, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentKind, ConversationChoice, SessionSpend } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";

export type ProviderReader = InterfaceHolder<typeof ModelProvider>;
type Target = { session: SessionId; conversation: ConversationKey };

// Intersect what this session's agents can use with what this person can read.
// SessionModels.list is worker-only. Never look up definitions, login info or auth.
async function offers(session: SessionId, read: ProviderReader, ctx: Ctx<PiRoamPrincipal>) {
	const list = await ctx.get(SessionModels, { workspace: session, agents: "own" });
	await until(list.complete, Boolean, ctx);
	const providers = await until(list.listed, () => true, ctx);
	const groups = await Promise.all(
		providers.rows.map(async ({ provider, name }) => {
			try {
				const ref = await read({ workspace: session, thing: provider }, ctx);
				const { rows } = await until(ref.models, () => true, ctx);
				return rows.map(({ model, name: title, thinkingLevels, contextWindow }) => ({
					provider,
					providerName: name,
					model,
					title,
					levels: thinkingLevels,
					window: contextWindow,
				}));
			} catch {
				return [];
			}
		}),
	);
	return groups.flat();
}

// Last measured context, not a sum of requests. Never re-use an old measurement
// after a compaction or reset. No estimating from private or incomplete messages.
export function measured(entries: readonly unknown[]) {
	for (let i = entries.length - 1; i >= 0; i--) {
		const e = entries[i] as EntryRecord;
		if (e.head !== undefined || e.kind === "pi.compaction" || e.kind === "pi.reset") return;
		if (e.kind !== "pi.assistant") continue;
		const m = e.model?.[0];
		if (m?.role !== "assistant" || !m.usage || ["aborted", "deferred", "error"].includes(m.stopReason)) continue;
		const { input, output, cacheRead, cacheWrite, totalTokens } = m.usage;
		if (![input, output, cacheRead, cacheWrite].every((n) => Number.isSafeInteger(n) && n >= 0)) continue;
		const tokens = totalTokens || input + output + cacheRead + cacheWrite;
		if (Number.isSafeInteger(tokens) && tokens > 0) return { tokens, input, output, cacheRead, cacheWrite };
	}
	return entries.length === 0 ? { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } : undefined;
}
async function spend({ session, conversation }: Target, ctx: Ctx<PiRoamPrincipal>) {
	const ledger = await ctx.get(SessionSpend, { session });
	if (!ledger.spend) return;
	const value = await until(ledger.spend, () => true, ctx);
	if (!value) return;
	const own = value.conversations.find((r) => r.conversation === conversation);
	if (!own) return;
	return {
		session: value.conversations.reduce((sum, r) => sum + r.costs.total, 0),
		conversation: own.costs.total,
		last: own.last && own.last !== "unknown" ? own.last.cost : null,
	};
}
function valid(raw: unknown): raw is ModelChoice {
	return (
		!!raw && typeof raw === "object" && Object.keys(raw).length === 3 && checkValue(ModelChoice, raw) === undefined
	);
}
export async function modelAction(
	args: Record<string, unknown>,
	target: Target,
	view: ConversationView,
	read: ProviderReader,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Record<string, JsonValue> | 400 | 403 | 409> {
	if (ctx.principal?.kind !== "person") return 403;
	const { session, conversation } = target;
	const changing = args.action === "setModel";
	const allowed = [
		"action",
		"session",
		"conversation",
		...(changing ? ["provider", "model", "thinking", "expected"] : []),
	];
	if (Object.keys(args).some((k) => !allowed.includes(k))) return 400;
	const choice = await ctx.get(ConversationChoice, target);
	const snapshot = async () => ({
		current: await until(choice.model, () => true, ctx),
		usage: measured(view.entries) ?? null,
		cost: (await spend(target, ctx).catch(() => null)) ?? null,
	});
	if (args.action === "modelStatus") return snapshot();
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(ctx.principal) });
	const answer = await until(access.answer, () => true, ctx);
	if (!answer) return 403;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
	const editable = !!agent.setModel && !(await until(choice.archived, () => true, ctx));
	if (!changing) {
		const options = await offers(session, read, ctx);
		return { ...(await snapshot()), editable, options };
	}
	if (!editable || !agent.setModel) return 403;
	const next = { provider: args.provider, model: args.model, thinking: args.thinking };
	if (!valid(next) || typeof args.expected !== "string" || args.expected.length > 4096) return 400;
	let prior: unknown;
	try {
		prior = JSON.parse(args.expected);
	} catch {
		return 400;
	}
	if (prior !== null && !valid(prior)) return 400;
	const options = await offers(session, read, ctx);
	if (!options.some((o) => o.provider === next.provider && o.model === next.model && o.levels.includes(next.thinking)))
		return 409;
	// Best-effort stale sheet check. Pi's setModel isn't a compare-and-swap.
	const now = await until(choice.model, () => true, ctx);
	if (now?.provider !== prior?.provider || now?.model !== prior?.model || now?.thinking !== prior?.thinking)
		return 409;
	await agent.setModel({ conversation, model: next }, ctx);
	return { saved: true };
}
