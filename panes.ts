// Native session side views. Resolve every target again on the person's own holds, never as an agent.
import {
	agentTool,
	type Ctx,
	checkValue,
	type KindName,
	Locate,
	NOT_ASKED,
	type SessionId,
	type ThingId,
	type ThingListRow,
	ThingPlace,
	ThingsList,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, ShownThings, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { type DocumentId, DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { ImageRef } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";

export type Resource = {
	id: string;
	title: string;
	kind: "document" | "web" | "image" | "session";
	thing?: string;
	workspace?: string;
	entry?: number;
	source?: string;
};
const openName = agentTool(Workspace.name, "open");
const validID = (s: unknown): s is ThingId =>
	typeof s === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(s);
function describe(row: ThingListRow, workspace: WorkspaceId): Resource | undefined {
	if (!row.letIn || !row.available || row.hidden || row.blocked || !validID(row.thing)) return;
	const doc = row.kind === DocumentKind.name;
	if ((doc || row.kind === "pi.canvas.board") && !row.ticks.includes("read")) return;
	return {
		id: `thing:${row.thing}`,
		title: row.name || "Untitled",
		kind: doc ? "document" : "web",
		thing: row.thing,
		workspace,
		source: row.kind,
	};
}
async function resolve(session: SessionId, thing: ThingId, ctx: Ctx) {
	const at = async (workspace: WorkspaceId) => {
		const located = (await ctx.get(Locate, { ...NOT_ASKED, workspace, thing })).located.value;
		if (located.kind === "ready" && (located.placement === "here" || located.placement === "above"))
			return describe(located.row, workspace);
		return undefined;
	};
	const local = await at(session);
	if (local) return local;
	// A thing the session shows may live elsewhere. ThingPlace requires independent caller access.
	const home = (await ctx.get(ThingPlace, { thing })).workspace.value;
	return home === session ? undefined : at(home);
}
export async function documentText(session: SessionId, thing: unknown, ctx: Ctx) {
	if (!validID(thing)) throw Error("Invalid document");
	const resource = await resolve(session, thing, ctx);
	if (!resource || resource.kind !== "document" || resource.workspace === undefined) throw Error("Unavailable");
	const ref = await ctx.get(DocumentKind.contract, {
		workspace: resource.workspace as WorkspaceId,
		thing: thing as DocumentId,
	});
	if (!ref.readText) throw Error("Unavailable");
	return ref.readText({}, ctx);
}

// Only images that actually appear in the public chat or result card. Never resolve an arbitrary raw part.
export function imagesOf(raw: unknown) {
	const e = raw as EntryRecord;
	const m = e.model?.[0];
	if (!m || !Array.isArray(m.content)) return [];
	const result = e.kind === "pi.tool-result" && m.role === "toolResult";
	const person = e.kind === INPUT_ENTRY && m.role === "user" && inputAuthor(e)?.kind === "person";
	if (!result && !person) return [];
	const parts = m.content as readonly unknown[];
	return (person ? saidParts(parts, e) : parts).flatMap((part) => {
		const image = part as { type?: string; mimeType?: string; ref?: ImageRef };
		const ref = image?.ref;
		if (
			image?.type !== "image" ||
			!ref ||
			ref.kind !== "entry" ||
			ref.entry !== e.id ||
			ref.message !== 0 ||
			parts[ref.part] !== part ||
			checkValue(ImageRef, ref) !== undefined
		)
			return [];
		const mime = image.mimeType;
		if (!mime || !["image/png", "image/jpeg", "image/webp", "image/gif", "image/heic", "image/avif"].includes(mime))
			return [];
		const pane: Resource = {
			id: `image:${e.id}:${ref.part}`,
			kind: "image",
			title: `Image ${e.id}.${ref.part + 1}`,
			entry: e.id,
		};
		return [{ pane, ref, mime }];
	});
}

// Preserve the same Open cards for people returning later. Only a successful canonical tool result is evidence.
function opened(raw: unknown) {
	const e = raw as EntryRecord;
	const m = e.model?.[0];
	if (e.kind !== "pi.tool-result" || m?.role !== "toolResult" || m.isError) return [];
	const data = m.details as { thing?: unknown; calls?: unknown } | undefined;
	if (m.toolName === openName && validID(data?.thing)) return [data.thing];
	const ids: ThingId[] = [];
	if (m.toolName === "codemode" && Array.isArray(data?.calls))
		for (const call of data.calls) {
			if (call?.name !== openName || call.status !== "ok" || typeof call.args !== "string" || call.args.length > 500)
				continue;
			try {
				const value = JSON.parse(call.args)?.thing;
				if (validID(value)) ids.push(value);
			} catch {
				/* truncated tool summary */
			}
		}
	return ids;
}
export async function resources(session: SessionId, entries: readonly unknown[], ctx: Ctx) {
	const media = entries.flatMap((e) => imagesOf(e).map((i) => i.pane));
	const here = new Map<string, Resource>();
	try {
		const list = await ctx.get(ThingsList, { workspace: session, kind: "" as KindName, from: "here" });
		const watch = await list.list.watch(ctx);
		try {
			for (const row of watch.value.rows) {
				if (
					row.fixed ||
					(!row.view &&
						row.kind !== DocumentKind.name &&
						row.kind !== "pi.canvas.board" &&
						row.kind !== "pi.html-widgets.widget")
				)
					continue;
				const r = describe(row, session);
				if (r) here.set(row.thing, r);
			}
		} finally {
			await watch.stop();
		}
	} catch {
		/* A transcript reader need not have the workspace listing. */
	}
	const latest = new Map<ThingId, number>();
	for (const e of entries)
		for (const thing of opened(e)) {
			// Reopening a thing should count as a recent Open even when it first appeared long ago.
			latest.delete(thing);
			latest.set(thing, (e as EntryRecord).id);
		}
	for (const [id, entry] of [...latest].slice(-20)) {
		const item = here.get(id) ?? (await resolve(session, id, ctx).catch(() => undefined));
		if (item) here.set(id, { ...item, entry });
	}
	return [...here.values(), ...media.slice(-60)];
}

// ShownThings isn't a log. Hold both channels only during one foreground long poll. Drain a burst before returning.
export async function watchPanes(session: SessionId, ctx: Ctx) {
	const ref = await ctx.get(ShownThings, { session });
	if (!ref.shown || !ref.shownPart) throw Error("No session access");
	const pending = new Set<ThingId>();
	let side = false;
	let finish!: () => void;
	const ready = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const handles = [];
	const timeout = setTimeout(finish, 12000);
	let drain: ReturnType<typeof setTimeout> | undefined;
	const wake = () => {
		drain ??= setTimeout(finish, 100);
	};
	const signal = ctx.abortSignal;
	signal?.addEventListener("abort", finish, { once: true });
	try {
		handles.push(
			await ref.shown.on(({ value }) => {
				if (pending.size < 20 && validID(value.thing)) pending.add(value.thing);
				wake();
			}, ctx),
		);
		handles.push(
			await ref.shownPart.on(() => {
				side = true;
				wake();
			}, ctx),
		);
		if (!signal?.aborted) await ready;
	} finally {
		clearTimeout(timeout);
		clearTimeout(drain);
		signal?.removeEventListener("abort", finish);
		for (const h of handles) h.stop();
	}
	const panes: Resource[] = [];
	for (const id of pending) {
		const target = await resolve(session, id, ctx).catch(() => undefined);
		if (target) panes.push(target);
	}
	if (side) panes.push({ kind: "session", id: `session:${session}`, title: "Session in Pi Roam", workspace: session });
	return { panes };
}
