# Duo Mobile HTTP API

`POST /x/bscott.duomobile/v1` takes JSON, authenticated by Pi with the person's bearer. No custom listener, account store or elevated context. The app sends `action`:

- `sessions`: `companion: {id, version}` (since 0.3.1; optional on older servers), recent visible sessions plus working, failed and needs-you sessions across projects, and the project picker. Uses Pi's selection windows, including subsequent pages for status and projects.
- `create`: `project`, `title` (empty to name from first message). Inherits location, privacy and model defaults. No prompt sent. Not idempotent: refresh before repeating if the connection fails.
- `thread`: `session`, `conversation`. Recent person and assistant text plus your own queued follow-ups (`queued: true`, negative IDs). One conversation snapshot; fetch up to four earlier pages for tool-heavy runs. Not a full transcript or live token stream. Optional `details` is a comma-separated allowlist: `context` (compaction and handoff markers), `calls` (tool names), `results` (name and success or failure), `usage` (model and total tokens). Each activity row carries `kind` and shares the source entry ID. Never returns image bytes, tool payloads, context summaries or reasoning.
- `send`: same target plus `text` and a UUID `requestId`. Pi applies the sender's submit grant and deduplicates retries. Queues a follow-up if busy.

`npm run check` and `npm test` run validation and an isolated test Pi with a faux provider.

## Native panels · v1 (Pi Duo build 3+)

`sessions` also returns `extensions: [{id,title,subtitle,symbol}]` from the current `bscott.duomobile.panels` registry, keyed by contributing plugin. `panel` with `panel: id` reads `{available:true,content}`. `perform` with `panel`, `op`, `target` and optional `item`, `text`, `place` and `due` (Unix milliseconds) returns `{available:true}` on success. Fields are strings (500 UTF-16 units max on actions). Refresh after writes; never retry a creation automatically. Disabled providers return `{available:false}`. No panel content in the widget feed. Older clients ignore metadata.

To contribute, bundle [duo-panel.ts](duo-panel.ts) in your plugin. In `server.ts`:

```ts
import { DuoPanels } from './duo-panel.ts';
// Within defineFacet((host,self) => { … })
self.contribute(DuoPanels, {
  title: 'Notes', subtitle: 'Quick reference', symbol: 'note.text',
  async read(ctx) {
    return {summary:'Reference',sections:[{id:'help',title:'Tips',rows:[{id:'tip',title:'Pin this panel'}]}]};
  }
});
```

One fixed, non-sensitive descriptor per plugin. No `requires` on Duo. Use stable unique IDs within each collection, SF Symbols, plain text, badges and optional session destinations. Commands can appear on the panel, section or row. `input` requests a title, title with optional date (`dated`) or title with project (`place`); omit for immediate actions. For checklists the first row command toggles `done`. Don't expose irreversible actions. Implement `perform(input,ctx)` with an explicit allowlist; all fields are untrusted. Recheck targets and grants through public contracts with **that caller ctx**, not an elevated store. See [the generated example](starter.mjs) and its [integration test](test/starter.test.ts). Use declarative JSON, not executable scripts, remote navigation instructions or arbitrary RPC methods.

### Bring your own Pi Roam plugin

Run `node starter.mjs /path/to/new-folder author.plugin-name` to generate a standalone read-only example and its contract and guide. It does not install anything or require access to this repository at runtime. For an existing plugin, copy just `duo-panel.ts` and adapt the contribution in the example's `server.ts`. Install on the user's Pi, never in iOS. Server code is trusted: only install plugins you trust. Any author can contribute; there's no centrally maintained catalog or approval list.

## Session panes · Pi Duo build 6+

- Request `thread` with `panes: "1"` for `panes` metadata. Includes readable session documents, local viewable things, recent successful Open targets (including code mode), and up to 60 committed chat/result images. No raw tool data. `entry` anchors a preview in the transcript. Existing clients receive the old shape.
- Long-poll `watchPanes` with `session` and `conversation` in the foreground. Renew after each response (12 seconds idle). The session's ShownThings stream spans conversations and isn't replayed. Side parts link back to the session, never forwarding opaque payloads. Historical Open cards cover some but not all gaps.
- `document` with the same target and `thing` returns `{markdown}` via the person's Markdown read grant. `image` with the same target and returned `id` rechecks that exact visible image part and returns uncached raster bytes (16 MiB max). No paths, URLs, arbitrary offsets, queued inbox entries, expanded mentions, or HTML source. Browser-only things open in the person's own browser session.
