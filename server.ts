import {
	attention,
	type Ctx,
	checkValue,
	contribute,
	defineFacet,
	PI_WORKSPACE,
	SelectionList,
	SessionId,
	until,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Http, type HttpRequest, type HttpResponse, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, type SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { DuoPanels, type Extension } from "./duo-panel.ts";
import { documentText, imagesOf, resources, watchPanes } from "./panes.ts";
import { mobilePlugin as mobile, mobileVersion } from "./plugin.ts";
import { pendingInputs, transcript } from "./transcript.ts";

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
const projects = mobile.selection("projects", { kinds: [Project], depth: "below", sort: [{ by: "name", dir: "asc" }] });
async function rows(selection: typeof recent.name, ctx: Ctx, all = true) {
	const list = await ctx.get(SelectionList, { selection, workspace: PI_WORKSPACE, screen: mobile.id("inbox") });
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
const bad = { kind: "error", status: 400 } as const;
const denied = { kind: "error", status: 403 } as const;

async function handle(req: HttpRequest, ctx: Ctx, panels: ReadonlyMap<string, Extension>): Promise<HttpResponse> {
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
		if (action === "sessions") {
			const [latest, busy, places] = await Promise.all([
				rows(recent.name, ctx, false),
				rows(active.name, ctx),
				rows(projects.name, ctx),
			]);
			const unique = new Map([...latest, ...busy].map((r) => [r.row, r]));
			const sessions = Array.from(unique.values(), (r) => ({
				id: r.row,
				title: r.name || "Untitled session",
				project: r.parent,
				status: r.attention,
				updated: r.touchedAt,
				conversation: (r.summary as SessionSummary | null)?.main ?? "1",
			}));
			return {
				kind: "json",
				headers: { "cache-control": "no-store" },
				value: {
					companion: { id: "bscott.duomobile", version: mobileVersion },
					extensions: Array.from(panels, ([id, { title, subtitle, symbol }]) => ({ id, title, subtitle, symbol })),
					sessions,
					projects: [{ id: PI_WORKSPACE, title: "Global" }, ...places.map((r) => ({ id: r.row, title: r.name }))],
				},
			};
		}
		if (action === "create") {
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
				action !== "send" &&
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
		if (
			action === "send" &&
			(typeof text !== "string" ||
				!text.trim() ||
				text.length > 12000 ||
				typeof requestId !== "string" ||
				!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId))
		)
			return bad;
		const thread = await ctx.get(AgentConversation, {
			session: session as SessionId,
			conversation: conversation as ConversationKey,
		});
		if (action === "watchPanes" || action === "document") {
			if (!thread.entries) return denied;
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
		if (action === "send" && typeof text === "string" && typeof requestId === "string") {
			if (!thread.submit) return denied;
			await thread.submit({ parts: [text], whenBusy: "followUp", requestId: `duo:${requestId}` }, ctx);
			return { kind: "json", headers: { "cache-control": "no-store" }, value: { sent: true } };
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
		const pending = pendingInputs(view.docs["pi.inbox"], ctx.principal.person);
		return {
			kind: "json",
			headers: { "cache-control": "no-store" },
			value: {
				messages: [...messages, ...pending],
				more: before !== undefined,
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
		self.contribute(Http, {
			routes: { [`POST ${mobile.route("v1")}`]: { handler: (req, ctx) => handle(req, ctx, panels.value) } },
		});
		return {};
	});
});
