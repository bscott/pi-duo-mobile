import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testModelProvider, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("resolves visible main-session files through the caller, excludes links and bounds text", async (t) => {
	const server = await testServer({ plugins: await plugins(t) }, context);
	try {
		const { pi } = await thingsStore(server.host, context);
		const by = await owner(server, context);
		const client = await server.client(by, context);
		const provider = await testModelProvider(server, { workspace: pi, by, script: ["Model changed"] }, context);
		const dir = `${server.home}/sample`;
		await mkdir(dir);
		await mkdir(`${dir}/src`);
		await writeFile(`${dir}/src/read me.md`, "Hello tide");
		await writeFile(`${dir}/.hidden`, "hidden");
		await writeFile(`${dir}/large`, "x".repeat(300001));
		await writeFile(`${dir}/binary`, Buffer.from([0, 1, 0, 255]));
		await symlink(`${dir}/src`, `${dir}/alias`);
		await symlink(`${dir}/.hidden`, `${dir}/shortcut`);
		const { project, session } = await client.root(async (ctx) => {
			const root = await ctx.get(Workspace, { workspace: pi });
			const { workspace: project } = await root.makeWorkspace!(
				{ kind: Project.name, name: "Duo tests", input: { folder: dir } },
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
		const folder = { session, conversation: "1", action: "workspaceFolder", path: "" };
		const read = { ...folder, action: "workspaceText", path: "src/read me.md" };
		for (const request of [folder, read]) {
			assert.equal((await post(request, stranger)).status, 403);
			assert.equal((await post({ ...request, conversation: "2345" })).status, 403);
			assert.equal((await post({ ...request, machine: "other" })).status, 400);
		}
		const list = await post(folder);
		assert.equal(list.status, 200);
		assert.equal(list.headers.get("cache-control"), "no-store");
		const body = (await list.json()) as { rows: { name: string }[] };
		assert.deepEqual(
			body.rows.map((r) => r.name),
			["src", "binary", "large"],
		);
		assert.ok(!JSON.stringify(body).includes(dir));
		const contents = await post(read);
		assert.equal(contents.status, 200);
		assert.deepEqual(await contents.json(), { text: "Hello tide" });
		const viewer = await post(read, reader);
		assert.ok([200, 403].includes(viewer.status));
		if (viewer.status === 200) assert.deepEqual(await viewer.json(), { text: "Hello tide" });
		for (const path of [
			".hidden",
			"../sample/.hidden",
			"/etc/test",
			"src//read me.md",
			"C:/bad",
			"src/..",
			"./file",
			"src\\a",
			"src/abc.",
			"file:stream",
			`${"a/".repeat(33)}b`,
		])
			assert.equal((await post({ ...read, path })).status, 400, path);
		for (const path of ["alias/read me.md", "shortcut"]) assert.equal((await post({ ...read, path })).status, 403);
		assert.equal((await post({ ...read, path: "large" })).status, 413);
		assert.equal((await post({ ...read, path: "binary" })).status, 422);
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
