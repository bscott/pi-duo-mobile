import type { PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import {
	attention,
	type Ctx,
	checkValue,
	contribute,
	defineFacet,
	isChordError,
	PI_WORKSPACE,
	RolePlaces,
	SelectionList,
	SessionId,
	until,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
	Http,
	type HttpRequest,
	type HttpResponse,
	ServerRuntime,
	serveSelections,
	thingAs,
} from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	SessionPresence,
	type SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { agentBadge, agents, badge, inboxPage } from "./activity.ts";
import { loadProvider } from "./apns.ts";
import { Attachments, attachmentIds, uploadInfo, uuid } from "./attachments.ts";
import { collaboration, sessionPlugins } from "./collaboration.ts";
import { history, references, resolveRefs } from "./conversation.ts";
import { DuoPanels, type Extension } from "./duo-panel.ts";
import { manage, management } from "./management.ts";
import { modelAction, type ProviderReader } from "./models.ts";
import { documentText, imagesOf, resources, watchPanes } from "./panes.ts";
import { mobilePlugin as mobile, mobileVersion } from "./plugin.ts";
import { locations, startOptions } from "./projects.ts";
import { Push } from "./push.ts";
import { prompts } from "./requests.ts";
import { activeRun, pendingInputs, recovery, transcript } from "./transcript.ts";
import { workspaceFile } from "./workspace.ts";

const recent = mobile.selection("recent", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});
const active = mobile.selection("active", {
	kinds: [SessionWorkspace],
	depth: "below",
	where: attention("working", "needs-you", "failed"),
	sort: [{ by: "touchedAt", dir: "desc" }],
});
const projects = mobile.selection("projects", {
	kinds: [Project],
	depth: "below",
	sort: [{ by: "name", dir: "asc" }],
});
// Global can be only an inert breadcrumb for people invited to a project or session.
// Selections require presence, so start at their own topmost memberships in that case.
async function rootsOf(ctx: Ctx) {
	const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
	const info = await until(root.info, () => true, ctx);
	if (info.present) return { globalId: info.workspace, roots: [{ workspace: PI_WORKSPACE, kind: "", name: "" }] };
	const grants = await ctx.get(RolePlaces, {
		under: PI_WORKSPACE,
		kind: "",
		containers: false,
		makes: "",
		activity: false,
	});
	const { rows } = await until(grants.list, () => true, ctx);
	const mine = new Set(rows.map((r) => r.workspace));
	return {
		globalId: info.workspace,
		roots: rows.filter((r) => !r.path.some((p) => p.workspace !== r.workspace && mine.has(p.workspace))),
	};
}
async function rows(selection: typeof recent.name, ctx: Ctx, workspace: WorkspaceId, all = true) {
	const list = await ctx.get(SelectionList, { selection, workspace, screen: mobile.id("inbox") });
	const watch = await list.list.watch(ctx);
	watch.start(async () => {});
	try {
		while (all && watch.value.moreAfter) {
			const size = watch.value.rows.length;
			await list.more(ctx);
			if (watch.value.rows.length <= size) break;
		}
		return watch.value.rows;
	} finally {
		await watch.stop();
	}
}
type Roots = Awaited<ReturnType<typeof rootsOf>>;

async function collect(ctx: Ctx, { roots }: Roots, selection: typeof recent.name, all = true) {
	const result = [];
	for (const { workspace } of roots) result.push(...(await rows(selection, ctx, workspace, all)));
	return result;
}

// One visibility rule for the app and for notifications, including project-only invitations.
async function visibleSessions(ctx: Ctx, scope: Roots) {
	const [latest, busy] = await Promise.all([
		collect(ctx, scope, recent.name, false),
		collect(ctx, scope, active.name),
	]);
	const unique = new Map([...latest, ...busy].map((r) => [r.row, r]));
	const sessions = [...unique.values()].map(({ row, name, parent, attention, touchedAt, summary }) => ({
		id: row,
		name,
		parent,
		attention,
		touchedAt,
		summary: summary as SessionSummary | null,
	}));
	// A selection lists descendants, not the root itself.
	for (const { workspace, kind } of scope.roots) {
		if (kind !== SessionWorkspace.name) continue;
		const session = await ctx.get(Workspace, { workspace });
		if (!session.activity) continue;
		const info = await until(session.info, () => true, ctx);
		if (!info.present) continue;
		const activity = await until(session.activity, () => true, ctx);
		sessions.push({
			id: workspace,
			name: info.name,
			parent: info.parent ?? PI_WORKSPACE,
			attention: activity.attention,
			touchedAt: activity.touchedAt,
			summary: activity.summary as SessionSummary | null,
		});
	}
	return sessions;
}

const bad = { kind: "error", status: 400 } as const;
const denied = { kind: "error", status: 403 } as const;

async function handle(
	req: HttpRequest,
	ctx: Ctx,
	panels: ReadonlyMap<string, Extension>,
	uploads: Attachments,
	push: Push,
	read: ProviderReader,
): Promise<HttpResponse> {
	if (
		ctx.principal?.kind !== "person" ||
		req.query.size ||
		!/^Bearer \S+$/i.test(req.headers.get("authorization") ?? "")
	)
		return denied;
	if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") return bad;
	let body: unknown;
	try {
		body = await req.json(65_536);
	} catch {
		return bad;
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return bad;
	const args = body as Record<string, unknown>;
	const { action, session, conversation, text, requestId, project, title, details } = args;
	// Use the person's own context throughout. The same admission rules and per-method grants as the web composer apply.
	try {
		if (action === "push" || action === "pushTest") {
			if (req.provenance.kind === "relayed") return denied;
			const value = await push.action(args, ctx);
			if (typeof value === "number") return { kind: "error", status: value };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (action === "panel" || action === "perform") {
			if (typeof args.panel !== "string") return bad;
			const provider = panels.get(args.panel);
			if (!provider) return { kind: "json", headers: { "cache-control": "no-store" }, value: { available: false } };
			if (action === "panel")
				return {
					kind: "json",
					headers: { "cache-control": "no-store" },
					value: { available: true, content: await provider.read(ctx) },
				};
			if (!provider.perform || typeof args.op !== "string" || typeof args.target !== "string") return bad;
			if (Object.values(args).some((v) => typeof v !== "string" || v.length > 500)) return bad;
			const optional = (key: string) => (typeof args[key] === "string" ? args[key] : "");
			await provider.perform(
				{
					op: args.op,
					target: args.target,
					item: optional("item"),
					text: optional("text"),
					due: optional("due"),
					place: optional("place"),
				},
				ctx,
			);
			return { kind: "json", headers: { "cache-control": "no-store" }, value: { available: true } };
		}
		if (
			action === "startOptions" ||
			action === "devices" ||
			action === "folders" ||
			action === "createProject" ||
			action === "createAt"
		) {
			const value = action === "startOptions" ? await startOptions(ctx) : await locations(args, ctx);
			if (typeof value === "number") return { kind: "error", status: value };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (management(action)) {
			const value = await manage(args, read, ctx as Ctx<PiRoamPrincipal>);
			if (typeof value === "number") return { kind: "error", status: value };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (action === "requestInbox") {
			const value = await inboxPage(args, ctx);
			if (value === 400) return bad;
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (action === "sessions") {
			const scope = await rootsOf(ctx);
			const { globalId, roots } = scope;
			const [visible, places] = await Promise.all([visibleSessions(ctx, scope), collect(ctx, scope, projects.name)]);
			const sessions = visible.map((r) => ({
				id: r.id,
				title: r.name || "Untitled session",
				project: r.parent === globalId ? PI_WORKSPACE : r.parent,
				status: r.attention,
				updated: r.touchedAt,
				conversation: r.summary?.main ?? "1",
			}));
			const choices = places.map((r) => ({ id: r.row, title: r.name }));
			for (const { workspace, kind, name } of roots) {
				if (kind === Project.name) choices.push({ id: workspace, title: name });
			}
			choices.sort((a, b) => a.title.localeCompare(b.title));
			if (roots.some((r) => r.workspace === PI_WORKSPACE)) choices.unshift({ id: PI_WORKSPACE, title: "Global" });
			sessions.sort((a, b) => b.updated - a.updated);
			return {
				kind: "json",
				headers: { "cache-control": "no-store" },
				value: {
					attachments: true,
					modelPicker: true,
					activityInbox: true,
					conversationTools: true,
					management: true,
					workspaceTools: true,
					collaboration: true,
					...(args.badges === "1" ? { requestCount: await badge(ctx).catch(() => null) } : {}),
					pushAvailable: await push.ready(ctx),
					projectSetup: true,
					companion: { id: "bscott.duomobile", version: mobileVersion },
					extensions: Array.from(panels, ([id, { title, subtitle, symbol }]) => ({ id, title, subtitle, symbol })),
					sessions,
					projects: choices,
				},
			};
		}
		if (action === "create") {
			if ("machine" in args || "folder" in args) return bad;
			if (
				typeof project !== "string" ||
				checkValue(WorkspaceId, project) !== undefined ||
				typeof title !== "string" ||
				title.length > 100
			)
				return bad;
			const parent = await ctx.get(Workspace, { workspace: project as WorkspaceId });
			if (!parent.makeWorkspace) return denied;
			const { workspace } = await parent.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					name: title.trim() || "New session",
					input: { nameFromFirstMessage: !title.trim() },
				},
				ctx,
			);
			return { kind: "json", headers: { "cache-control": "no-store" }, value: { id: workspace } };
		}
		if (
			(action !== "thread" &&
				action !== "here" &&
				action !== "sessionPlugins" &&
				action !== "sendPeople" &&
				action !== "workspaceFolder" &&
				action !== "workspaceText" &&
				action !== "history" &&
				action !== "mentions" &&
				action !== "sendRefs" &&
				action !== "steerRefs" &&
				action !== "compact" &&
				action !== "agents" &&
				action !== "models" &&
				action !== "modelStatus" &&
				action !== "setModel" &&
				action !== "steer" &&
				action !== "steerFiles" &&
				action !== "withdraw" &&
				action !== "restore" &&
				action !== "stop" &&
				action !== "send" &&
				action !== "attach" &&
				action !== "sendFiles" &&
				action !== "image" &&
				action !== "document" &&
				action !== "watchPanes") ||
			typeof session !== "string" ||
			!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(session) ||
			checkValue(SessionId, session) !== undefined ||
			typeof conversation !== "string" ||
			checkValue(ConversationKey, conversation) !== undefined
		)
			return bad;
		const target = { session: session as SessionId, conversation: conversation as ConversationKey };
		if (action === "here" || action === "sessionPlugins" || action === "sendPeople") {
			const fields = ["action", "session", "conversation"];
			if (action === "sendPeople") fields.push("text", "requestId");
			if (Object.keys(args).some((k) => !fields.includes(k))) return bad;
			const { thread, here } = await collaboration(target, ctx);
			const headers = { "cache-control": "no-store" };
			if (action === "here") return { kind: "json", headers, value: await here() };
			if (action === "sessionPlugins")
				return { kind: "json", headers, value: { plugins: await sessionPlugins(ctx).catch(() => []) } };
			if (
				typeof text !== "string" ||
				!text.trim() ||
				text.length > 12000 ||
				typeof requestId !== "string" ||
				!uuid.test(requestId)
			)
				return bad;
			if (!thread.submit) return denied;
			// Never accept structured mentions: @Pi would redirect chat to the agent.
			await thread.submit(
				{ parts: [text], to: "people", whenBusy: "followUp", requestId: `duo:people:${requestId}` },
				ctx,
			);
			return { kind: "json", headers, value: { sent: true } };
		}
		if (action === "workspaceFolder" || action === "workspaceText") {
			const value = await workspaceFile(target, args, ctx);
			if (typeof value === "number") return { kind: "error", status: value };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (action === "history") {
			const value = await history(target, args, ctx);
			if (typeof value === "number") return { kind: "error", status: value };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		const labels = async () =>
			(await visibleSessions(ctx, await rootsOf(ctx))).map((r) => ({
				id: r.id,
				title: r.name || "Untitled session",
			}));
		if (action === "mentions" || action === "compact") {
			const thread = await ctx.get(AgentConversation, target);
			if (!thread.entries || !thread.view || !(await until(thread.view, () => true, ctx))) return denied;
			if (action === "compact") {
				if (!thread.compact) return denied;
				if (
					typeof args.instructions !== "string" ||
					args.instructions.length > 12000 ||
					Object.keys(args).some((k) => !["action", "session", "conversation", "instructions"].includes(k))
				)
					return bad;
				const instructions = args.instructions.trim();
				try {
					await thread.compact(instructions ? { instructions } : {}, ctx);
				} catch (error) {
					if (isChordError(error) && error.code === "invalid") return { kind: "error", status: 409 };
					throw error;
				}
				return { kind: "json", headers: { "cache-control": "no-store" }, value: { accepted: true } };
			}
			if (!thread.submit) return denied;
			if ("refs" in args) {
				const refs = await resolveRefs(args.refs, target, labels, ctx);
				if (typeof refs === "number") return { kind: "error", status: refs };
				return { kind: "json", headers: { "cache-control": "no-store" }, value: { readable: true } };
			}
			const rows = (await references(target, labels, ctx)).map(({ kind, id, label }) => ({ kind, id, label }));
			return { kind: "json", headers: { "cache-control": "no-store" }, value: { rows } };
		}
		if (action === "attach") {
			const upload = uploadInfo(args.name, args.size);
			if (
				!upload ||
				Object.keys(args).some((k) => !["action", "session", "conversation", "name", "size"].includes(k))
			)
				return bad;
			const thread = await ctx.get(AgentConversation, target);
			if (!thread.submit || !thread.entries) return denied;
			// The grant is session-wide. Check that the requested conversation exists before issuing a PUT.
			await thread.entries({ limit: 1 }, ctx);
			const value = await uploads.attach(target, upload, ctx);
			if (value === 429) return { kind: "error", status: 429 };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		const rich = action === "sendRefs" || action === "steerRefs";
		if (rich || action === "send" || action === "sendFiles" || action === "steer" || action === "steerFiles") {
			if (typeof text !== "string" || text.length > 12000 || typeof requestId !== "string" || !uuid.test(requestId))
				return bad;
			let ids: string[] | undefined;
			if (!rich && "refs" in args) return bad;
			if (
				rich &&
				Object.keys(args).some(
					(k) => !["action", "session", "conversation", "requestId", "text", "refs", "attachments"].includes(k),
				)
			)
				return bad;
			if (action === "sendFiles" || action === "steerFiles" || (rich && "attachments" in args)) {
				ids = attachmentIds(args.attachments);
				const fields = ["action", "session", "conversation", "text", "requestId", "attachments", "refs"];
				if (!ids || Object.keys(args).some((k) => !fields.includes(k))) return bad;
			} else if ((!rich && !text.trim()) || "attachments" in args) return bad;
			const thread = await ctx.get(AgentConversation, target);
			if (!thread.submit) return denied;
			const refs = rich ? await resolveRefs(args.refs, target, labels, ctx) : [];
			if (typeof refs === "number") return { kind: "error", status: refs };
			const parts = ids ? await uploads.parts(target, ids, text, ctx) : text ? [text] : [];
			if (typeof parts === "number") return { kind: "error", status: parts };
			if (refs.length) {
				if (parts.length) parts.push("\n");
				for (const [i, ref] of refs.entries()) {
					if (i) parts.push(" ");
					parts.push(ref);
				}
			}
			await thread.submit(
				{
					parts,
					whenBusy: action === "steerRefs" || action === "steer" || action === "steerFiles" ? "steer" : "followUp",
					requestId: `duo:${requestId}`,
				},
				ctx,
			);
			return { kind: "json", headers: { "cache-control": "no-store" }, value: { sent: true } };
		}
		const thread = await ctx.get(AgentConversation, target);
		if (action === "agents") {
			if (!thread.view || !thread.entries || !(await until(thread.view, () => true, ctx))) return denied;
			return { kind: "json", headers: { "cache-control": "no-store" }, value: await agents(target.session, ctx) };
		}
		if (action === "models" || action === "modelStatus" || action === "setModel") {
			if (!thread.view || !thread.entries) return denied;
			const view = (await until(thread.view, () => true, ctx)) as ConversationView | null;
			if (!view) return denied;
			const value = await modelAction(args, target, view, read, ctx as Ctx<PiRoamPrincipal>);
			if (typeof value === "number") return { kind: "error", status: value };
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (action === "stop" || action === "withdraw" || action === "restore") {
			const reply = (changed: boolean) =>
				({ kind: "json", headers: { "cache-control": "no-store" }, value: { changed } }) as const;
			if (!thread.view || typeof ctx.principal.person !== "string") return denied;
			const view = (await until(thread.view, () => true, ctx)) as ConversationView | null;
			if (!view) return denied;
			if (action === "stop") {
				if (!thread.abort) return denied;
				if (typeof args.run !== "string" || !/^[st]:[1-9]\d{0,15}$/.test(args.run)) return bad;
				// Refuse a stale tap. Pi's stop method targets the conversation, not a task.
				if (activeRun(view.docs["pi.live"]) !== args.run) return reply(false);
				await thread.abort(ctx);
				return reply(true);
			}
			if (
				typeof args.item !== "string" ||
				!/^[1-9]\d{0,15}$/.test(args.item) ||
				!Number.isSafeInteger(Number(args.item))
			)
				return bad;
			const item = Number(args.item);
			if (action === "restore") {
				if (!thread.returned || !thread.take) return denied;
				const mine = recovery(await until(thread.returned, () => true, ctx));
				if (!mine.some((row) => row.item === item && row.text !== undefined)) return reply(false);
				return reply(await thread.take({ item }, ctx));
			}
			if (!thread.withdraw) return denied;
			const mine = pendingInputs(view.docs["pi.inbox"], ctx.principal.person, true);
			if (!mine.some((row) => row.id === -1 - item && row.plain)) return reply(false);
			return reply((await thread.withdraw({ item }, ctx)) === "withdrawn");
		}
		if (action === "watchPanes" || action === "document") {
			if (!thread.entries) return denied;
			if (action === "watchPanes" && args.here === "1") await ctx.get(SessionPresence, { session: target.session });
			const value =
				action === "watchPanes"
					? await watchPanes(session as SessionId, ctx)
					: await documentText(session as SessionId, args.thing, ctx);
			return { kind: "json", headers: { "cache-control": "no-store" }, value };
		}
		if (action === "image") {
			if (!thread.entries || !thread.image) return denied;
			const match = typeof args.id === "string" ? /^image:([1-9]\d{0,14}):\d{1,6}$/.exec(args.id) : null;
			if (!match) return bad;
			const entry = Number(match[1]) as EntryRecord["id"];
			const page = await thread.entries({ minEntry: entry, maxEntry: entry, limit: 1 }, ctx);
			const image = page.items.flatMap(imagesOf).find((i) => i.pane.id === args.id);
			if (!image) return denied;
			const bytes = await thread.image(image.ref, ctx);
			if (bytes.length > 16 * 1024 * 1024) return { kind: "error", status: 413 };
			return {
				kind: "bytes",
				mime: image.mime,
				headers: { "cache-control": "no-store" },
				size: bytes.length,
				read: async (start, length) => bytes.subarray(start, start + length),
			};
		}
		if (typeof ctx.principal.person !== "string" || !thread.entries || !thread.view) return denied;
		// One snapshot for both sides of the queue-to-history transition: no gap or double echo.
		const view = (await until(thread.view, () => true, ctx)) as ConversationView | null;
		if (!view) return denied;
		let items: readonly unknown[] = view.entries;
		let messages = transcript(items, details);
		let before = view.before;
		let scanned = view.entries.length;
		// Tool-heavy runs can fill the entire window without one visible message.
		// Only page backwards; never mix a newer commit with this snapshot's inbox.
		for (
			let n = 0;
			before !== undefined && n < 4 && (scanned < 80 || messages.filter((m) => !m.assistant).length < 3);
			n++
		) {
			const page = await thread.entries({ maxEntry: before, limit: 80 }, ctx);
			const first = page.items[0] as EntryRecord | undefined;
			scanned += page.items.length;
			if (args.panes === "1") items = [...page.items, ...items];
			messages = [...transcript(page.items, details), ...messages];
			before = page.more && first && first.id > 1 ? ((first.id - 1) as EntryRecord["id"]) : undefined;
		}
		const controls = args.controls === "1";
		const pending = pendingInputs(view.docs["pi.inbox"], ctx.principal.person, controls);
		const run = activeRun(view.docs["pi.live"]);
		const returned =
			controls && thread.returned && thread.take ? recovery(await until(thread.returned, () => true, ctx)) : [];
		return {
			kind: "json",
			headers: { "cache-control": "no-store" },
			value: {
				messages: [...messages, ...pending],
				...(args.agents === "1" ? { agentBadge: await agentBadge(target.session, ctx).catch(() => null) } : {}),
				...(controls
					? {
							controls: {
								send: !!thread.submit,
								withdraw: !!thread.withdraw,
								...(run ? { run, stop: !!thread.abort } : {}),
								returned,
							},
						}
					: {}),
				more: before !== undefined,
				...(args.tools === "1"
					? { before: before === undefined ? null : String(before), canCompact: !!thread.compact }
					: {}),
				...(args.requests === "1"
					? { requests: await prompts(target.session, conversation, ctx).catch(() => []) }
					: {}),
				...(args.panes === "1" ? { panes: await resources(session as SessionId, items, ctx) } : {}),
			},
		};
	} catch {
		return denied;
	}
}
export default defineFacet((host) => {
	serveSelections(host, [recent, active, projects]);
	host.serve(DuoPanels, {
		compose(table) {
			const panels = new Map<string, Extension>();
			for (const { plugin, value } of table) {
				// A broken optional descriptor must not prevent chat or widgets from decoding the inbox.
				if (
					!value ||
					typeof value.read !== "function" ||
					typeof value.title !== "string" ||
					!value.title.trim() ||
					typeof value.subtitle !== "string" ||
					typeof value.symbol !== "string"
				)
					continue;
				if (!panels.has(plugin)) panels.set(plugin, value);
			}
			return panels;
		},
	});
	contribute(host, mobile.id("http"), (self) => {
		const panels = self.registry(DuoPanels);
		const read = thingAs(self, ModelProvider);
		const uploads = new Attachments();
		const runtime = self.registry(ServerRuntime);
		const push = new Push(async (ctx) => visibleSessions(ctx, await rootsOf(ctx)));
		self.onLive(async (ctx) => {
			const { dataDir, host } = runtime.value;
			const provider = await loadProvider(dataDir).catch(() => undefined);
			await push.live(dataDir, host, provider, ctx);
		});
		self.contribute(Http, {
			routes: {
				[`POST ${mobile.route("v1")}`]: {
					handler: (req, ctx) => handle(req, ctx, panels.value, uploads, push, read),
				},
			},
		});
		return {};
	});
});
