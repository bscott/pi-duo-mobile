import { posix, win32 } from "node:path";
import {
	type Ctx,
	checkValue,
	mayMake,
	PI_WORKSPACE,
	RolePlaces,
	TypedPath,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { MachineId, Machines } from "@earendil-works/pi-roam/v1/environments";
import { Files, FolderListing } from "@earendil-works/pi-roam/v1/files";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";

// Global is a real workspace. A person invited only to a project may have
// permission to make sessions there, without being able to create at Global.
async function rootAccess(ctx: Ctx) {
	const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
	const info = await until(root.info, () => true, ctx);
	const makes = info.present && root.makes ? await until(root.makes, () => true, ctx) : [];
	return {
		root,
		workspace: info.workspace,
		global: mayMake(makes, SessionWorkspace),
		canProject: mayMake(makes, Project),
	};
}
export async function startOptions(ctx: Ctx) {
	const { global, canProject } = await rootAccess(ctx);
	const allowed = await ctx.get(RolePlaces, {
		under: PI_WORKSPACE,
		kind: Project.name,
		containers: false,
		makes: SessionWorkspace.name,
		activity: false,
	});
	const { rows } = await until(allowed.list, () => true, ctx);
	const projects = rows
		.map((row) => ({ id: row.workspace, title: row.name }))
		.sort((a, b) => a.title.localeCompare(b.title));
	return { global, canProject, projects };
}

// The device and its Files are always resolved through the caller at Global.
// Ask again on every read and make; never fall back from a disconnected device.
export async function locations(
	args: Record<string, unknown>,
	ctx: Ctx,
): Promise<
	| 400
	| 403
	| 409
	| 422
	| { devices: { id: string; name: string; ready: boolean }[] }
	| { folder: string; parent: string | null; entries: { name: string; path: string }[]; more: boolean }
	| { id: string }
> {
	const { action, machine, folder, title } = args;
	const { root, workspace, global, canProject } = await rootAccess(ctx);
	if (action === "createProject" ? !canProject : action === "createAt" ? !global : !global && !canProject) return 403;
	const machines = await ctx.get(Machines, { workspace });
	const { rows } = await until(machines.machines, () => true, ctx);
	const usable = rows.filter((r) => r.access === "use");
	if (action === "devices")
		return { devices: usable.map((r) => ({ id: r.machine, name: r.name, ready: r.status === "ready" })) };
	if (
		typeof machine !== "string" ||
		checkValue(MachineId, machine) !== undefined ||
		typeof folder !== "string" ||
		(folder !== "" && checkValue(TypedPath, folder) !== undefined)
	)
		return 400;
	const chosen = usable.find((r) => r.machine === machine);
	if (!chosen) return 403;
	if (chosen.status !== "ready") return 409;
	const files = await ctx.get(Files, { workspace, machine: chosen.machine });
	if (action === "folders") {
		if (args.hidden !== undefined && args.hidden !== "1" && args.hidden !== "0") return 400;
		let path = folder;
		if (!path) {
			const home = await until(files.home, () => true, ctx);
			if (home.kind !== "found") return 422;
			path = home.home;
		}
		const placed = await files.folder({ path }, ctx).catch(() => null);
		if (!placed) return 422;
		const listing = await ctx.get(FolderListing, {
			workspace,
			machine: chosen.machine,
			path: placed,
			folders: true,
			hidden: args.hidden === "1",
			screen: "bscott.duomobile.folders",
		});
		const watch = await listing.entries.watch(ctx);
		watch.start(async () => {});
		try {
			const status = await until(listing.status, (s) => s.kind !== "reading", ctx);
			if (status.kind !== "read") return 422;
			while (watch.value.moreAfter && watch.value.rows.length < 1000) {
				const n = watch.value.rows.length;
				await listing.more({}, ctx);
				if (watch.value.rows.length <= n) break;
			}
			const entries = watch.value.rows.map((r) => ({ name: r.name, path: r.path }));
			const parent = (placed.startsWith("/") ? posix : win32).dirname(placed);
			return { folder: placed, parent: parent === placed ? null : parent, entries, more: watch.value.moreAfter };
		} finally {
			await watch.stop();
		}
	}
	if (!root.makeWorkspace) return 403;
	if (
		!folder ||
		typeof title !== "string" ||
		title.length > 100 ||
		(action === "createProject" && (!title.trim() || (args.private !== "0" && args.private !== "1")))
	)
		return 400;
	const verified = await files.folder({ path: folder }, ctx).catch(() => null);
	if (!verified) return 422;
	if (verified !== folder) return 409;
	const location = { folder: verified, machine: chosen.machine };
	const input =
		action === "createProject"
			? { kind: Project.name, name: title.trim(), input: { ...location, private: args.private === "1" } }
			: {
					kind: SessionWorkspace.name,
					name: title.trim() || "New session",
					input: { location: { kind: "folder", location }, nameFromFirstMessage: !title.trim() },
				};
	const made = await root.makeWorkspace(input, ctx);
	return { id: made.workspace };
}
