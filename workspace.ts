import { posix, win32 } from "node:path";
import { type Ctx, checkValue, type JsonValue, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { FileName, Files, FolderListing } from "@earendil-works/pi-roam/v1/files";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { registry } from "./activity.ts";

// Only relative, visible leaf names. No machine, base directory, absolute path,
// upload handle or signed URL is accepted from (or returned to) the phone.
export function visibleLeaf(name: string) {
	return (
		!name.startsWith(".") &&
		!/[\p{Cc}:]/u.test(name) &&
		!/[. ]$/.test(name) &&
		checkValue(FileName, name) === undefined
	);
}
export async function workspaceFile(
	{ session, conversation }: { session: SessionId; conversation: ConversationKey },
	args: Record<string, unknown>,
	ctx: Ctx,
): Promise<Record<string, JsonValue> | 400 | 403 | 409 | 413 | 422> {
	const { path, action } = args;
	if (
		Object.keys(args).some((k) => !["session", "conversation", "action", "path"].includes(k)) ||
		typeof path !== "string" ||
		path.length > 4096
	)
		return 400;
	const names = path ? path.split("/") : [];
	if (names.length > 32 || !names.every(visibleLeaf) || (action === "workspaceText" && !names.length)) return 400;
	const agent = await registry(session, ctx);
	if (!agent.main || !agent.location || (await until(agent.main, () => true, ctx)) !== conversation) return 403;
	const location = await until(agent.location, () => true, ctx);
	if (!location) return 409;
	const { folder, machine } = location;
	const paths = folder.startsWith("/") ? posix : win32;
	const files = await ctx.get(Files, { workspace: session, machine });
	let current = await files.folder({ path: folder }, ctx);
	if (current !== folder) return 409;
	// Resolve through the signed-in person's Files at every level. Never follow
	// a directory link or trust a name from an earlier folder snapshot.
	for (const [i, name] of names.entries()) {
		const result = await files.entry({ folder: current, name }, ctx);
		if (
			result.kind !== "present" ||
			result.entry.kind === "symlink" ||
			result.entry.path !== paths.join(current, name)
		)
			return 403;
		const entry = await files.info({ path: result.entry.path }, ctx);
		if (entry.path !== result.entry.path || entry.kind !== result.entry.kind) return 409;
		if (action === "workspaceText" && i === names.length - 1) {
			if (entry.kind !== "file") return 400;
			if (entry.size > 300000) return 413;
			const body = await files.read({ path: entry.path }, ctx);
			if (body.kind !== "text" || body.text.includes("\0")) return 422;
			if (body.size > 300000 || Buffer.byteLength(body.text) > 300000) return 413;
			return { text: body.text };
		}
		if (entry.kind !== "directory") return 400;
		current = await files.folder({ path: entry.path }, ctx);
		if (current !== entry.path) return 409;
	}
	const listing = await ctx.get(FolderListing, {
		workspace: session,
		machine,
		path: current,
		folders: false,
		hidden: false,
		screen: "bscott.duomobile.workspace",
	});
	const watch = await listing.entries.watch(ctx);
	watch.start(async () => {});
	try {
		const status = await until(listing.status, (s) => s.kind !== "reading", ctx);
		if (status.kind !== "read") return 422;
		while (watch.value.moreAfter && watch.value.rows.length < 1000) {
			const count = watch.value.rows.length;
			await listing.more({}, ctx);
			if (watch.value.rows.length <= count) break;
		}
		const rows = watch.value.rows
			.slice(0, 1000)
			.filter((row) => row.kind !== "symlink" && visibleLeaf(row.name) && row.path === paths.join(current, row.name))
			.map(({ name, kind, size, modified }) => ({ name, directory: kind === "directory", size, modified }));
		return { rows, cut: watch.value.moreAfter || watch.value.rows.length > 1000 };
	} finally {
		await watch.stop();
	}
}
