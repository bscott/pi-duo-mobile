import assert from "node:assert/strict";
import { it } from "node:test";

import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("manages only visible workspaces, idle sessions and permitted provider cache settings", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(server, { workspace: pi, by, script: ["Model changed"] }, context);
		const { project, session } = await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const { workspace: project } = await root.makeWorkspace!(
				{ kind: Project.name, name: "Duo tests", input: { folder: server.home } },
				ctx,
			);
			const p = await ctx.get(Workspace, { workspace: project });
			const { workspace: session } = await p.makeWorkspace!(
				{
					kind: SessionWorkspace.name,
					name: "Faux",
					input: { model: { provider, model: "faux-1", thinking: "off" } },
				},
				ctx,
			);
			return { project, session };
		}, context);
		const token = server.token(by);
		const reader = server.token(await person(server, { name: "Reader", in: [project], role: "viewer" }, context));
		const post = (body: unknown, auth = token) =>
			fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "Content-Type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
				body: JSON.stringify(body),
			});
		const stranger = server.token(await person(server, { name: "Other", in: [], role: "viewer" }, context));
		const call = async (action: string, fields: Record<string, string> = {}, auth = token) => {
			const res = await post({ action, ...fields }, auth);
			assert.equal(res.status, 200, action);
			assert.equal(res.headers.get("cache-control"), "no-store");
			return (await res.json()) as {
				id: string;
				name: string;
				parent: string;
				canRename: boolean;
				canArchive: boolean;
				changed: boolean;
				rows: {
					id: string;
					name: string;
					canEdit: boolean;
					canRestore: boolean;
					archivedAt: number;
					parent: string;
					retention: string;
					warm: boolean;
					models: number;
				}[];
			};
		};
		const sessionFields = { workspace: session },
			projectFields = { workspace: project };
		for (const fields of [sessionFields, projectFields]) {
			const me = await call("workspaceInfo", fields);
			assert.ok(me.canRename);
			const view = await call("workspaceInfo", fields, reader);
			assert.equal(view.canRename, false);
			assert.equal(view.canArchive, false);
			assert.equal((await post({ action: "workspaceInfo", ...fields }, stranger)).status, 403);
			const rename = { action: "renameWorkspace", ...fields, expected: me.name, name: "New title" };
			assert.equal((await post(rename, reader)).status, 403);
			for (const name of ["", "  ", "line\nbreak", "x".repeat(201)])
				assert.equal((await post({ ...rename, name })).status, 400);
			assert.equal((await post({ ...rename, expected: "Stale" })).status, 409);
			assert.equal((await post({ ...rename, private: "1" })).status, 400);
			assert.equal((await post(rename)).status, 200);
			assert.equal((await call("workspaceInfo", fields)).name, "New title");
			assert.equal((await post(rename)).status, 409);
		}
		assert.equal((await post({ action: "workspaceInfo", workspace: pi })).status, 403);
		assert.equal((await post({ action: "providers", ...sessionFields }, stranger)).status, 403);
		assert.equal((await post({ action: "providers", ...projectFields })).status, 403);
		const listed = (await call("providers", sessionFields)).rows;
		assert.equal(listed.length, 1);
		const first = listed[0]!;
		assert.equal(first.id, provider);
		assert.equal(first.models, 2);
		assert.equal(first.canEdit, true);
		assert.deepEqual(Object.keys(first).sort(), [
			"canEdit",
			"canRefresh",
			"catalog",
			"id",
			"models",
			"name",
			"refreshed",
			"retention",
			"status",
			"type",
			"warm",
		]);
		const control = { ...sessionFields, provider, expected: first.name };
		const change = { ...control, action: "providerCache", prior: "short:1", retention: "long", warm: "0" };
		assert.equal((await post(change, reader)).status, 403);
		assert.equal((await post({ ...change, prior: "short:0" })).status, 409);
		assert.equal((await post({ ...change, expected: "Different provider" })).status, 409);
		assert.equal((await post({ ...change, provider: session })).status, 403);
		assert.equal((await post({ ...change, warm: "true" })).status, 400);
		assert.equal((await post({ ...change, account: "x" })).status, 400);
		assert.equal((await post({ ...control, action: "refreshProvider" })).status, 409);
		assert.equal((await post(change)).status, 200);
		assert.equal((await post(change)).status, 409);
		const after = (await call("providers", sessionFields)).rows[0];
		assert.equal(after?.warm, false);
		assert.equal(after?.retention, "long");
		const before = await call("workspaceInfo", sessionFields);
		assert.equal(before.canArchive, true);
		const archive = { action: "archiveSession", ...sessionFields, expected: before.name, parent: before.parent };
		assert.equal((await post({ ...archive, ...projectFields })).status, 403);
		assert.equal((await post(archive, reader)).status, 403);
		assert.equal((await post({ ...archive, parent: pi })).status, 409);
		assert.equal((await post(archive)).status, 200);
		const rows = (await call("archivedSessions")).rows;
		const row = rows.find((r) => r.id === session);
		assert.ok(row?.canRestore);
		assert.equal(row.parent, project);
		assert.equal((await post({ action: "archivedSessions" }, stranger)).status, 403);
		assert.ok(!(await call("archivedSessions", {}, reader)).rows.some((r) => r.canRestore));
		const restore = { ...archive, action: "restoreSession", archivedAt: String(row.archivedAt) };
		assert.equal((await post(restore, reader)).status, 403);
		assert.equal((await post({ ...restore, archivedAt: "1" })).status, 409);
		assert.equal((await post(restore)).status, 200);
		assert.equal((await call("workspaceInfo", sessionFields)).name, before.name);
		assert.ok(!(await call("archivedSessions")).rows.some((r) => r.id === session));
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
