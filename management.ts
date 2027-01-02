import {
	ArchivedList,
	type Ctx,
	checkValue,
	type JsonValue,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	sessionOf,
	until,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { ProviderReader } from "./models.ts";

type Fields = Record<string, unknown>;
type Result = Record<string, JsonValue> | 400 | 403 | 409 | 502;
const actions = {
	workspaceInfo: [],
	renameWorkspace: ["expected", "name"],
	archiveSession: ["expected", "parent"],
	archivedSessions: [],
	restoreSession: ["parent", "expected", "archivedAt"],
	providers: [],
	refreshProvider: ["provider", "expected"],
	providerCache: ["provider", "expected", "prior", "retention", "warm"],
} as const;
export function management(action: unknown): action is keyof typeof actions {
	return typeof action === "string" && Object.hasOwn(actions, action);
}

// The archive is the caller's view, not a lookup by arbitrary archived ID.
async function archiveRows(ctx: Ctx) {
	const list = await ctx.get(ArchivedList, { workspace: PI_WORKSPACE, screen: "bscott.duomobile.archive" });
	const watch = await list.list.watch(ctx);
	watch.start(async () => {});
	try {
		while (watch.value.moreAfter) {
			const size = watch.value.rows.length;
			await list.more(ctx);
			if (size >= watch.value.rows.length) break;
		}
		return watch.value.rows.filter((r) => r.kind === SessionWorkspace.name);
	} finally {
		await watch.stop();
	}
}
async function archiveParent(id: WorkspaceId, ctx: Ctx) {
	const ref = await ctx.get(Workspace, { workspace: id });
	const info = await until(ref.info, () => true, ctx);
	return info.present && ref.archiveWorkspace ? ref : undefined;
}
// SessionModels is only the candidate list. Resolve the interface as the person
// in that same session; no authorize, configuration, account or diagnostic data.
async function providers(
	workspace: WorkspaceId,
	args: Fields,
	read: ProviderReader,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Result> {
	const index = await ctx.get(SessionModels, { workspace: sessionOf(workspace), agents: "own" });
	await until(index.complete, Boolean, ctx);
	const { rows } = await until(index.listed, () => true, ctx);
	if (args.action === "providers") {
		const groups = await Promise.all(
			rows.map(async ({ provider, name }) => {
				try {
					const ref = await read({ workspace, thing: provider }, ctx);
					const [info, models, cache, live] = await Promise.all([
						until(ref.info, () => true, ctx),
						until(ref.models, () => true, ctx),
						until(ref.promptCache, () => true, ctx),
						until(ref.modelsRefreshedAt, () => true, ctx),
					]);
					return [
						{
							id: provider,
							name,
							type: info.providerName,
							status: info.status,
							catalog: info.catalog.kind,
							models: models.rows.length,
							retention: cache.retention,
							warm: cache.warm,
							canEdit: !!ref.setPromptCache,
							canRefresh: !!ref.refreshModels && live.kind !== "none",
							refreshed: live.kind === "refreshed" ? live.at : null,
						},
					];
				} catch {
					return [];
				}
			}),
		);
		return { rows: groups.flat() };
	}
	const row = rows.find((r) => r.provider === args.provider);
	if (!row) return 403;
	const ref = await read({ workspace, thing: row.provider }, ctx);
	if (args.action === "refreshProvider") {
		if (!ref.refreshModels) return 403;
		if (row.name !== args.expected || (await until(ref.modelsRefreshedAt, () => true, ctx)).kind === "none")
			return 409;
		try {
			await ref.refreshModels({}, ctx);
		} catch {
			return 502;
		}
		return { changed: true };
	}
	if (!ref.setPromptCache) return 403;
	const { retention, warm } = args;
	if ((retention !== "long" && retention !== "short") || (warm !== "1" && warm !== "0")) return 400;
	const cache = await until(ref.promptCache, () => true, ctx);
	if (args.expected !== row.name || args.prior !== `${cache.retention}:${cache.warm ? "1" : "0"}`) return 409;
	const result = await ref.setPromptCache({ retention, warm: warm === "1" }, ctx);
	return { changed: result.retention === retention && result.warm === (warm === "1") };
}
export async function manage(args: Fields, read: ProviderReader, ctx: Ctx<PiRoamPrincipal>): Promise<Result> {
	if (ctx.principal?.kind !== "person") return 403;
	const { action, workspace } = args;
	if (!management(action)) return 400;
	const keys = ["action", ...(action === "archivedSessions" ? [] : ["workspace"]), ...actions[action]];
	if (Object.keys(args).length !== keys.length || keys.some((k) => typeof args[k] !== "string")) return 400;
	if (action === "archivedSessions") {
		const rows = await archiveRows(ctx);
		const parents = new Map<WorkspaceId, boolean>();
		for (const { parent } of rows)
			if (!parents.has(parent)) parents.set(parent, !!(await archiveParent(parent, ctx).catch(() => undefined)));
		return {
			rows: rows.map(({ workspace: id, name, parent, archivedAt }) => ({
				id,
				name,
				parent,
				archivedAt,
				canRestore: parents.get(parent) === true,
			})),
		};
	}
	if (typeof workspace !== "string" || !workspace || checkValue(WorkspaceId, workspace) !== undefined) return 400;
	const id = workspace as WorkspaceId;
	if (action === "restoreSession") {
		const row = (await archiveRows(ctx)).find((r) => r.workspace === id);
		if (!row) return 403;
		const parent = await archiveParent(row.parent, ctx);
		if (!parent?.archiveWorkspace) return 403;
		if (args.expected !== row.name || args.parent !== row.parent || args.archivedAt !== String(row.archivedAt))
			return 409;
		const result = await parent.archiveWorkspace({ workspace: id, archived: false }, ctx);
		return { changed: !result.archived };
	}
	const ref = await ctx.get(Workspace, { workspace: id });
	const info = await until(ref.info, () => true, ctx);
	if (!info.present || info.workspace !== id || (info.kind !== Project.name && info.kind !== SessionWorkspace.name))
		return 403;
	const session = info.kind === SessionWorkspace.name;
	if (action === "renameWorkspace") {
		if (!ref.setName) return 403;
		if (typeof args.name !== "string" || !args.name.trim() || args.name.length > 200 || /[\p{Cc}]/u.test(args.name))
			return 400;
		if (args.expected !== info.name) return 409;
		await ref.setName({ name: args.name.trim() }, ctx);
		return { changed: true };
	}
	if (action === "workspaceInfo" || action === "archiveSession") {
		const parent = session && info.parent ? await archiveParent(info.parent, ctx).catch(() => undefined) : undefined;
		const state = session && ref.activity ? await until(ref.activity, () => true, ctx) : null;
		const idle =
			state !== null && state.attention === "none" && state.summary?.run !== "busy" && !state.summary?.busy;
		if (action === "workspaceInfo")
			return {
				id,
				name: info.name,
				kind: session ? "session" : "project",
				parent: info.parent,
				restricted: info.private,
				canRename: !!ref.setName,
				canArchive: !!parent && idle,
			};
		if (!session || !parent?.archiveWorkspace) return 403;
		if (!idle || args.expected !== info.name || args.parent !== info.parent) return 409;
		const result = await parent.archiveWorkspace({ workspace: id, archived: true }, ctx);
		return { changed: result.archived };
	}
	if (!session) return 403;
	return providers(id, args, read, ctx);
}
