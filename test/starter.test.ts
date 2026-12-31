import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { plugins } from "./plugins.ts";

it("discovers the generated read-only panel without any other extensions", async (t) => {
	const installed = await plugins(t);
	const panel = "example.fieldnotes";
	const example = join(dirname(installed[0]!), panel);
	execFileSync(process.execPath, ["starter.mjs", example, panel]);
	const server = await testServer({ plugins: [...installed, example] }, context);
	try {
		const token = server.token(await owner(server, context));
		const post = (action: string, id = panel) =>
			fetch(`http://127.0.0.1:${server.port}/x/bscott.duomobile/v1`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
				body: JSON.stringify({ action, panel: id, op: "toggle", target: "row" }),
			});
		const inbox = await post("sessions");
		assert.equal(inbox.status, 200);
		assert.deepEqual(
			((await inbox.json()) as { extensions: { id: string }[] }).extensions.map((p) => p.id),
			[panel],
		);
		const result = await post("panel");
		assert.match(result.headers.get("cache-control") ?? "", /no-store/);
		assert.match(await result.text(), /Hello from example\.fieldnotes/);
		assert.equal((await post("perform")).status, 400);
		assert.deepEqual(await (await post("panel", "off")).json(), { available: false });
		assert.deepEqual(server.errors, []);
	} finally {
		await server.close(context);
	}
});
