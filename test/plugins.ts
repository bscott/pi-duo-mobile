import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { TestContext } from "node:test";
import { TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
export async function plugins(t: TestContext) {
	const root = await mkdtemp(`${tmpdir()}/pi-duo-mobile-`);
	t.after(() => rm(root, { recursive: true, force: true }));
	const folder = `${root}/duo-mobile`;

	await cp(process.cwd(), folder, {
		recursive: true,
		filter: (f) => f === process.cwd() || /\.(ts|json)$/.test(f),
	});
	return [folder, TEST_MODEL_PROVIDER];
}
