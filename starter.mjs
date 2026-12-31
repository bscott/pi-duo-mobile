// Make a standalone plugin, not a live install. Never copy the companion's private state or dependencies.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function starter(folder, name = "example.fieldnotes") {
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(name))
		throw new Error("Choose a unique author.plugin-name");
	await mkdir(folder);
	const json = (value) => `${JSON.stringify(value, null, "\t")}\n`;
	const save = (file, data) => writeFile(join(folder, file), data, { flag: "wx" });
	const title = "Field Notes";
	const description = "Example native Pi Duo panel for a self-hosted Pi Roam server.";
	await copyFile(new URL("./duo-panel.ts", import.meta.url), join(folder, "duo-panel.ts"));
	await save(
		"plugin.ts",
		`import { plugin } from "@earendil-works/pi-roam/v1";\nexport const fieldNotesPlugin = plugin("${name}");\n`,
	);
	await save("plugin.json", json({ name, title, description, version: "0.1.0" }));
	await save(
		"package.json",
		json({
			name: name.replaceAll(".", "-"),
			private: true,
			license: "MIT",
			type: "module",
			version: "0.1.0",
			description,
			keywords: ["pi-roam-plugin"],
			peerDependencies: { "@earendil-works/pi-roam": "^1.12.0" },
			devDependencies: { "@earendil-works/pi-roam": "1.12.0", typescript: "7.1.1-rc", "@types/node": "22.19.19" },
			scripts: { check: "tsc -p . && pi-roam plugin check ." },
		}),
	);
	await save("tsconfig.json", json({ extends: "@earendil-works/pi-roam/tsconfig.plugin.json", include: ["*.ts"] }));
	await save(
		"server.ts",
		`import { defineFacet } from "@earendil-works/pi-roam/v1";
import { DuoPanels } from "./duo-panel.ts";

export default defineFacet((_host, self) => {
\tself.contribute(DuoPanels, {
\t\ttitle: "Field Notes",
\t\tsubtitle: "Your first native panel",
\t\tsymbol: "book.closed",
\t\tasync read(ctx) {
\t\t\t// Use ctx for every data read, not a privileged server context.
\t\t\tif (ctx.principal?.kind !== "person") throw Error("Sign in first");
\t\t\treturn {
\t\t\t\tsummary: "Connected to Pi Roam",
\t\t\t\tsections: [{
\t\t\t\t\tid: "guide", title: "Getting started",
\t\t\t\t\trows: [{id: "hello", title: "Hello from ${name}", detail: "Edit server.ts to show your own data.", badge: "Ready", tone: "working"}],
\t\t\t\t}],
\t\t\t};
\t\t},
\t});
});
`,
	);
	await save(
		"README.md",
		`# Field Notes

${description} Source runs only on Pi Roam. The phone renders native components from JSON, never downloaded code.

## Try it

1. On your own Pi Roam 1.12 server, enable Duo Mobile 0.2 or newer. Use Pi Duo build 3 or newer on your phone.
2. Pick a unique plugin name in plugin.json and plugin.ts and the matching package name in package.json. Inspect the code before installing. From this folder run \`npm install --ignore-scripts\`, \`npm run check\`, then \`pi-roam plugin install "$PWD"\`.
3. Connect Pi Duo to that server. Refresh the sidebar, open Extensions → Field Notes, then tap the pin for quick access. Change server.ts, check it and run \`pi-roam apply\`. No Xcode required. Disable the plugin in Pi Roam to remove the panel.

## Adapt an existing plugin

Copy duo-panel.ts beside your server facet. Import DuoPanels and put the self.contribute block inside your existing defineFacet; don't replace the existing facet or its web interface. Use the bundled contract as the schema. No app-side allowlist or extra listener. Discovery is by the contributing plugin's ID; use a non-sensitive title, subtitle and SF Symbol, not per-user data. Return stable, unique row and section IDs, with plain text and optional badges or session links. A web view alone will not appear.

For writes include commands on a panel, section or row. Example: \`{ title: "Add note", op: "add", target: notebookID, input: "text" }\`. Inputs: text, dated (optional Unix milliseconds), place (project ID). Omit input for immediate reversible commands. The first command on a row with done is its toggle. Implement perform(input,ctx) next to read(ctx). Treat all fields as untrusted: allowlist operations, validate lengths and targets, look up the resource using the caller's ctx and check that the intended method is granted before calling it. Never pass secrets in descriptors, commands or URLs. Keep irreversible or privileged operations out of one-tap actions.
`,
	);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	if (!process.argv[2]) throw new Error("Usage: node starter.mjs NEW_FOLDER [author.plugin-name]");
	await starter(process.argv[2], process.argv[3]);
}
