import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	type SessionId,
	ThingsList,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("starts at Global or a picked machine folder, then makes a project with inherited location and caller-only options", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const by = await owner(server, context);
		const token = server.token(by);
		const { pi } = await thingsStore(server.host, context);
		const post = (body: Record<string, string>, auth = token) =>
			fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
				body: JSON.stringify(body),
			});
		const get = async (body: Record<string, string>, auth = token) => {
			const response = await post(body, auth);
			assert.equal(response.status, 200, body.action);
			assert.equal(response.headers.get("cache-control"), "no-store");
			return response.json();
		};
		const client = await server.client(by, context);
		const location = async (id: SessionId) =>
			client.root(async (ctx) => {
				const list = await ctx.get(ThingsList, { workspace: id, kind: AgentKind.name, from: "here" });
				const row = (await until(list.list, () => true, ctx)).rows.find((r) => r.letIn && r.available);
				assert.ok(row);
				const thing = idOf(AgentKind, row);
				assert.ok(thing);
				const agent = await ctx.get(AgentKind.contract, { workspace: id, thing });
				return await until(agent.location, () => true, ctx);
			}, context);
		const start = { action: "startOptions" };
		assert.deepEqual(await get(start), { global: true, canProject: true, projects: [] });
		const global = (await get({ action: "create", project: "", title: "Global chat" })) as { id: SessionId };
		assert.ok(global.id);
		const inbox = (await get({ action: "sessions" })) as {
			projectSetup: boolean;
			sessions: { id: string; project: string }[];
		};
		assert.equal(inbox.projectSetup, true);
		assert.equal(inbox.sessions.find((r) => r.id === global.id)?.project, "");
		const devices = (await get({ action: "devices" })) as { devices: { id: string; ready: boolean }[] };
		const machine = devices.devices.find((m) => m.ready)?.id;
		assert.ok(machine);
		const home = (await get({ action: "folders", machine, folder: "" })) as { folder: string };
		assert.ok(home.folder);
		const base = await realpath(server.home);
		const folder = join(base, "Duo project α");
		await mkdir(folder);
		await mkdir(join(folder, "child"));
		await mkdir(join(folder, ".hidden"));
		await writeFile(join(folder, "file.txt"), "test");
		const list = { action: "folders", machine, folder };
		assert.deepEqual(await get(list), {
			folder,
			parent: base,
			more: false,
			entries: [{ name: "child", path: join(folder, "child") }],
		});
		const hidden = (await get({ ...list, hidden: "1" })) as { entries: unknown[] };
		assert.equal(hidden.entries.length, 2);
		const spot = { machine, folder };
		const many = join(folder, "many");
		await mkdir(many);
		for (let i = 0; i < 204; i++) await mkdir(join(many, `sub-${i}`));
		const page = (await get({ ...list, folder: many })) as { entries: unknown[]; more: boolean };
		assert.equal(page.entries.length, 204);
		assert.equal(page.more, false);
		assert.equal((await post({ ...spot, action: "create", project: "", title: "" })).status, 400);
		const create = { ...spot, action: "createProject", title: "Fresh project", private: "1" };
		assert.equal((await post({ ...create, title: " " })).status, 400);
		assert.equal((await post({ ...create, folder: "relative" })).status, 400);
		assert.equal((await post({ ...create, folder: join(folder, "file.txt") })).status, 422);
		assert.equal((await post({ ...create, machine: "gone" })).status, 403);
		const viewer = server.token(await person(server, { name: "Reader", in: [pi], role: "viewer" }, context));
		for (const action of [create, list, { action: "devices" }, { ...spot, action: "createAt", title: "" }])
			assert.equal((await post(action, viewer)).status, 403);
		const direct = (await get({ ...spot, action: "createAt", title: "Once" })) as { id: SessionId };
		assert.deepEqual(await location(direct.id), spot);
		const { id } = (await get(create)) as { id: SessionId };
		const p = await client.root(
			async (ctx) => await until((await ctx.get(Workspace, { workspace: id })).info, () => true, ctx),
			context,
		);
		assert.ok(p.present && p.private);
		const session = (await get({ action: "create", project: id, title: "" })) as { id: SessionId };
		assert.deepEqual(await location(session.id), spot);
		const editor = server.token(await person(server, { name: "Project editor", in: [id], role: "editor" }, context));
		assert.deepEqual(await get(start, editor), {
			global: false,
			canProject: false,
			projects: [{ id, title: create.title }],
		});
		assert.equal((await post(list, editor)).status, 403);
		const observer = server.token(await person(server, { name: "Invited", in: [id], role: "participant" }, context));
		assert.deepEqual(await get(start, observer), { global: false, canProject: false, projects: [] });
		assert.equal(server.errors.length, 0);
	} finally {
		await server.close(context);
	}
});
