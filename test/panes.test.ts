import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { agentTool, BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { BoardKind } from "@earendil-works/pi-roam/v1/canvas";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	owner,
	person,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { imagesOf, type Resource } from "../panes.ts";
import { plugins } from "./plugins.ts";

it("only allows public image references, not hidden expansions or unrelated entries", () => {
	const image = (part: number) => ({
		type: "image",
		mimeType: "image/png",
		ref: { kind: "entry", entry: 17, message: 0, part },
	});
	const entry = {
		kind: INPUT_ENTRY,
		id: 17,
		data: { author: { kind: "person" }, mentions: [{ blocks: 1 }] },
		model: [{ role: "user", content: [image(0), image(1), image(2)] }],
	};
	assert.deepEqual(
		imagesOf(entry).map((i) => i.pane.id),
		["image:17:1"],
	);
	assert.deepEqual(imagesOf({ ...entry, id: 18 }), []);
	assert.deepEqual(imagesOf({ ...entry, kind: "pi.compaction" }), []);
});

it("opens real documents and returns images only through their granted session", { timeout: 35000 }, async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const by = await owner(server, context);
		const token = server.token(by);
		const stranger = server.token(await person(server, { name: "Other" }, context));
		const { pi } = await thingsStore(server.host, context);
		const client = await server.client(by, context);
		const markdown = "# Draft\n\nThis is **live**.";
		const { project, doc } = await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const { workspace: project } = await root.makeWorkspace!(
				{ kind: Project.name, name: "Pane test", input: { folder: server.home } },
				ctx,
			);
			const ws = await ctx.get(Workspace, { workspace: project });
			const { thing: doc } = await ws.makeThing!(
				{ kind: DocumentKind.name, name: "Project draft", input: { markdown } },
				ctx,
			);
			return { project, doc };
		}, context);
		const png = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
			"base64",
		);
		await writeFile(`${server.home}/diagram.png`, png);
		const provider = await testModelProvider(
			server,
			{
				workspace: pi,
				by,
				script: [
					callAnswer("codemode", {
						code: `return await tools.${agentTool(Workspace.name, "open")}({thing:"${doc}"})`,
					}),
					callAnswer("read", { path: "diagram.png" }),
					"Ready",
				],
			},
			context,
		);
		const { session, local, widget } = await client.root(async (ctx) => {
			const place = await ctx.get(Workspace, { workspace: project });
			const { workspace: session } = await place.makeWorkspace!(
				{
					kind: SessionWorkspace.name,
					name: "Pane check",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
				},
				ctx,
			);
			const here = await ctx.get(Workspace, { workspace: session });
			const { thing: local } = await here.makeThing!(
				{ kind: DocumentKind.name, name: "Local draft", input: { markdown } },
				ctx,
			);
			const { thing: widget } = await here.makeThing!(
				{
					kind: WidgetKind.name,
					name: "Counter",
					input: { html: "<!doctype html><button>Widget only content</button>" },
				},
				ctx,
			);
			await here.makeThing!({ kind: BoardKind.name, name: "Sketch", input: {} }, ctx);
			return { session, local, widget };
		}, context);
		const post = (fields: Record<string, string>, auth = token) =>
			fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${auth}` },
				body: JSON.stringify({ session, conversation: "1", ...fields }),
			});
		const read = async (fields: Record<string, string>) => {
			const response = await post(fields);
			assert.equal(response.status, 200, fields.action);
			return (await response.json()) as { panes: Resource[]; markdown: string; messages: { text: string }[] };
		};
		const note = { action: "document", thing: local };
		assert.equal((await post(note, stranger)).status, 403);
		assert.equal((await read(note)).markdown, markdown);
		assert.equal((await read({ action: "thread" })).panes, undefined);
		const query = { action: "thread", panes: "1" };
		const first = await read(query);
		assert.ok(first.panes.some((p) => p.source === BoardKind.name && p.kind === "web" && p.title === "Sketch"));
		assert.ok(first.panes.some((p) => p.thing === local && p.kind === "document"));
		assert.deepEqual(
			first.panes.find((p) => p.thing === widget),
			{
				id: `thing:${widget}`,
				title: "Counter",
				kind: "web",
				thing: widget,
				workspace: session,
				source: WidgetKind.name,
			},
		);
		assert.ok(!JSON.stringify(first).includes("Widget only content"));
		assert.equal((await post({ ...note, thing: widget })).status, 403);
		assert.equal((await post(query, stranger)).status, 403);
		const live = read({ action: "watchPanes" });
		await delay(450);
		await read({ action: "send", requestId: crypto.randomUUID(), text: "Please show the draft and diagram" });
		const event = await live;
		assert.equal(event.panes[0]?.thing, doc);
		for (let i = 0; ; i++) {
			const page = await read(query);
			if (page.messages.some((m) => m.text === "Ready")) {
				assert.ok(page.panes.some((p) => p.thing === doc && p.entry));
				const image = page.panes.find((p) => p.kind === "image");
				assert.ok(image);
				const request = { action: "image", id: image.id };
				assert.equal((await post(request, stranger)).status, 403);
				assert.equal((await post({ ...request, id: `image:${image.entry}:999` })).status, 403);
				const response = await post(request);
				assert.equal(response.status, 200);
				assert.equal(response.headers.get("content-type"), "image/png");
				assert.match(response.headers.get("cache-control") ?? "", /no-store/);
				assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
				break;
			}
			assert.ok(i < 45);
			await delay(200);
		}
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
