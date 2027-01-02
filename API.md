# Duo Mobile HTTP API

`POST /x/bscott.duomobile/v1` takes JSON, authenticated by Pi with the person's bearer. No custom listener, account store or elevated context. The app sends `action`:

- `sessions`: `companion: {id, version}` (since 0.3.1; optional on older servers), recent visible sessions plus working, failed and needs-you sessions across projects, and the project picker. Uses Pi's selection windows, including subsequent pages for status and projects. If Global is only an inert ancestor, the inbox starts at the caller’s own topmost memberships, including directly shared sessions.
- `create`: `project`, `title` (empty to name from first message). Inherits location, privacy and model defaults. No prompt sent. Not idempotent: refresh before repeating if the connection fails.
- `thread`: `session`, `conversation`. Recent person and assistant text plus your own queued follow-ups (`queued: true`, negative IDs). One conversation snapshot; fetch up to four earlier pages for tool-heavy runs. Not a full transcript or live token stream. Optional `details` is a comma-separated allowlist: `context` (compaction and handoff markers), `calls` (tool names), `results` (name and success or failure), `usage` (model and total tokens). Each activity row carries `kind` and shares the source entry ID. Never returns image bytes, tool payloads, context summaries or reasoning.
- `send`: same target plus `text` and a UUID `requestId`. Pi applies the sender's submit grant and deduplicates retries. Queues a follow-up if busy.

`npm run check` and `npm test` run validation and an isolated test Pi with a faux provider.

## Requests and agents · server 0.10.0+

`sessions` advertises `activityInbox: true`. Send `badges: "1"` for `requestCount`, Pi’s exact count of actionable requests for the caller (null if unavailable). This is independent of session attention. No count is inferred from the first page.

- `requestInbox` + `section` (`actionable`, `open`, `closed`) and optional `after` → `{rows,next}`. A page has up to 25 entries in Pi’s order. Use the returned opaque `next` as `after` until null. Rows contain `id`, `kind` (same fixed categories as chat), `place` (the visible workspace path), `raised` (epoch ms) and `state` (actionable, waiting, unavailable, answered, declined, resolved, expired or closed). No description, input, tool reference, answer or participant list. Only Pi’s official detail page handles a response.
- `agents` + `session`, `conversation` → `{active,archived}` for the readable session. `active` means not archived, not necessarily working. Each item has `conversation`, `name`, `state` (busy, idle, stopped or failed), `updated` (epoch ms), `forked` and optional model ID `model`. No run detail, raw tool data or paths. Read a conversation via `thread` with its key; use the normal caller’s grants.
- `thread` + `agents: "1"` adds `agentBadge` for that session (non-archived `total` and `busy`, or null if unavailable). Never treat a count or a list entry as permission to modify a request or an agent.

## Models and usage · server 0.9.0+

`sessions` advertises `modelPicker: true`. The following actions require both `session` and `conversation`. The conversation must exist and be readable. As with chat, use the signed-in person’s own bearer; the server returns no-store responses.

- `modelStatus` → `current` (null or `{provider,model,thinking}`), `usage` (null or `{tokens,input,output,cacheRead,cacheWrite}` for the latest measured successful assistant step in the current view after any reset/compaction), `cost` (null or `{session,conversation,last}` in USD; `last` can be null). Session spend covers all conversations, including archived subagents. Measurements do not count subsequent unsent or unmeasured work. No content, provider login or model definitions are returned.
- `models` adds `editable` and `options` with `{provider,providerName,model,title,levels,window}`. These are the session’s offered chat models whose providers the person can read. The pair `(provider, model)` identifies a model. `levels` lists the supported thinking values; `window` is in tokens.
- `setModel` requires `provider`, `model`, `thinking` and `expected` (the previous `current` serialized as a JSON **string**, including `"null"` for none). Checks Configure, archive state, current offers, level and previous choice before calling Pi’s conversation-specific setter. Returns `{saved:true}`. HTTP 409 means reload and review, not automatic retry. The check is not an atomic compare-and-swap. No new message, default change or provider configuration is performed.

## Run controls · server 0.8.0+

Opt in with `thread` + `controls: "1"`. `controls` contains `send`, `withdraw`, optional live `run` and `stop` permission, and `returned` (up to 16 of your stopped drafts: `item` and optional `text`). Your queued messages also report `delivery` (`steer` or `followUp`) and `plain`. Older clients and servers omit controls. Do not infer Stop from a session badge or Send from Read.

All writes use `session`, `conversation` and the authenticated caller. `steer` and `steerFiles` take the same fields as `send` and `sendFiles` but steer at the next step rather than wait for the end of a run. If idle either starts work. Keep request IDs stable across retries.

- `stop` + `run`: compare the current live run before calling Pi's ordinary conversation Stop. This is a stale-tap guard, not atomic compare-and-stop. It affects everyone in the conversation and withdraws pending messages to their senders. Never automatically retry it.
- `withdraw` + `item` (decimal string, `-1 - message.id` for a pending row): remove one of your own pending plain texts. Only restore its displayed words to the draft on success. Editing is withdrawal, not a second send.
- `restore` + `item` (returned item as decimal string): claim a plain-text draft once across devices. Reading never claims it. Messages with mentions, attachments or oversized text are left for the web composer.

These three writes reply `{changed: boolean}`. On `false`, refresh without changing the draft. If disconnected before confirmation, check the current queue before resending anything. No control requires a new server-side identity or grants.

## Pending requests · server 0.7.0+

`thread` with `requests: "1"` adds `requests: [{ id, kind }]`, newest first. `kind` is `provider`, `make`, `question` or `review`. The caller’s 100 newest actionable Inbox rows are checked for a visible committed entry in this exact session and conversation. Expired, withdrawn, answered, declined and inaccessible requests are omitted. A failed Inbox lookup yields no buttons, not a failed conversation. Without the flag (or on older servers), the property is absent.

Treat `id` as an opaque request identifier, never an address or a capability. Open the connected Pi’s authenticated Inbox detail after a tap. The Pi form owns the final confirmation, credential flow and authority checks. There is no native answer or approval endpoint.

## Opt-in push · server 0.6.0+

`sessions` adds a top-level `pushAvailable` boolean. Only `true` means a provider is configured. An absent flag means an older server. See [APNs setup](APNS.md). No credentials are included or required for chat. Push actions require a direct, authenticated device-link sign-in, not a relay. Use only the string fields below; no custom recipients, alert text, URLs or targets.

- `push`: `instance` (a stable, lowercase, hyphenated UUID generated for this local profile), `events` (comma-separated, distinct subset of `done`, `failed`, `request`), and `token` (the device’s current APNs token as lowercase hex, 16–256 bytes, no spaces). Repost on token rotation or preference changes. Updates replace the full selection. Returns `{enabled:boolean,available:boolean}`. Without a provider, registration returns both false and does not save a new token.
- `push` with `instance` and `events: ""` and **no** `token` removes that registration, including when the provider is unavailable. Unregister before disconnecting. The person, sign-in and instance must match. Removing an absent registration is a no-op.
- `pushTest`: `instance` only. Sends one fixed test to that registration, not to a token supplied by the caller. Returns `{sent:boolean}`; `true` means APNs accepted it, not that it was displayed. A missing registration or provider returns false.

Responses are uncached. Bad fields return 400, missing or refused credentials 401/403, conflicting registration (including a token in use by another profile) 409, and limits 429. Four registrations per person, 64 per Pi. Per minute: 20 changed registrations per person or token, 240 per Pi; one test per token, two per person, 30 per Pi. Automated delivery drops excess alerts (eight per token, 32 per person, 120 per Pi each minute) rather than queueing them. A storage problem can return 503; never assume an unsuccessful opt-out persisted. Revoke the sign-in if in doubt.

APNs payload: `{aps:{alert:{title,body},sound:"default"},instance,event,target}`. Alert text is fixed. Use `instance` to select the local profile. `done` and `failed` target a session UUID; `request` targets an opaque Pi RequestId; `test` targets `""`. Never treat an alert as authorization. Recheck the destination with the signed-in Pi when opening.

Monitoring runs inside the live server facet with the subscriber’s current grants. It checks `MySignIns`, reads the same visible session windows as `sessions` and uses `RequestInbox.actionablePage` for unanswered requests, **not** `needs-you`. Only advancing `SessionSummary.answeredAt` marks an answer; a stop alone does not. A failed run takes precedence. Polling coalesces changes; requests resolved between polls, events outside the window or during outages, and transient delivery errors can be missed. No replay on registration or restart. Invalid tokens and revoked sign-ins are removed when detected.

The Pi’s private data directory holds `duo-mobile-push.json` (0600): person ID, sign-in ID, instance, event choices and APNs device token, never a bearer or content. Protect this file and any backups. Delivery baselines and rate limits are in memory only.

## Starting sessions · Pi Duo build 14+ (server 0.5.0+)

`sessions` includes `projectSetup: true` when these actions are supported. Don’t infer creation permission from visibility in the inbox. All actions use the person’s current grants. POST fields are strings. Responses are not cached.

- `startOptions` returns `{global, canProject, projects: [{id,title}]}`. `global` allows a session without a project. `canProject` permits project creation at Global. Projects are limited to those where Pi allows making sessions.
- `devices` returns `{devices: [{id,name,ready}]}` with Use at Global. Require `ready` for selection. `folders` takes `machine` (a device ID), `folder` (full path or `""` for home) and optional `hidden` (`"1"` to include hidden directories). Returns `{folder,parent,entries:[{name,path}],more}`. The parent is null at a filesystem root. Up to 1,000 directories; when `more` is true, enter a path directly to reach an unlisted folder. Uses Pi Files, not the server process’s filesystem.
- `createProject` takes `title` (required, up to 100 UTF-16 units), `machine`, `folder` (the resolved path from `folders`) and `private` (`"1"` private, `"0"` inherit access). It creates a real project at Global with Pi’s model defaults. Returns `{id}`. Start a session separately via `create` with that project ID. If session creation fails, **reuse the project**.
- `create` with `project: ""` uses Global defaults. `createAt` takes `title` (may be empty), `machine` and resolved `folder` to set a one-session location at Global without a project. Both return `{id}`. Never retry an unconfirmed creation blindly. Do not send location fields to `create`.

A changed path or unavailable machine can return 409, an unreadable folder 422, malformed input 400, and access refusal 403. Re-select rather than switching machines silently. Existing `sessions` and `create` clients need no migration.

## Composer attachments · Pi Duo build 13+ (server 0.4.0+)

Check for `attachments: true` at the **top level** of `sessions`, not in `companion`. Without it, offer text only. `send` rejects an `attachments` field. Never fall back to a text send on attachment failure.

All POST fields are strings. Use the same sign-in, `session` and `conversation` throughout. A message takes 1–6 distinct handles in order, up to 16 MiB per file and 32 MiB total.

1. POST `action: "attach"`, `session`, `conversation`, `name` and `size` (positive decimal byte count, e.g. `"123"`). Use a trimmed leaf filename of at most 120 UTF-8 bytes, not `.` or `..`; no slashes, backslashes, colons, control characters, bidi controls or line breaks. Requires Send and access to Pi Files on the conversation’s machine. Returns `{id, url}`: an opaque UUID and a one-use relative Pi Files URL.
2. Immediately PUT the raw bytes to that exact URL on the **same origin**, including its query, **without** the bearer or redirects. Never log or share the URL: it authenticates this PUT for 60 seconds. Wait for HTTP 200. For a failed or expired PUT, reserve again. Pi Files controls the transfer itself; Duo checks the declared size at reservation and the landed file and size before sending.
3. POST `action: "sendFiles"`, `session`, `conversation`, `text` (may be `""`), `requestId` (a fresh UUID per message) and `attachments: JSON.stringify([id, ...])` (a string, not an array). Returns `{sent:true}`. Pi submits all files together as `pi.files.file` mentions after the text, as a follow-up if busy. The sender’s queue and committed thread show `@filename` labels without mention expansions.

For a lost send response, retry with the **same requestId** for Pi’s normal deduplication. Handles are scoped to this sign-in, session, conversation and machine and expire after 30 minutes or a plugin restart. HTTP 410 means a handle expired, was lost, the machine changed, or the file is missing or no longer matches: reserve and upload again, keeping the send’s requestId. Another sign-in or conversation is denied (403); an aggregate over 32 MiB returns 413. Too many live handles (96 per sign-in, 1024 per server, including sent files held for retry) returns 429; wait for old handles to expire. Handle expiration does not remove landed files from Pi Files.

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

## Conversation tools (0.11.0)

`sessions.conversationTools` advertises these session + conversation operations. `thread` with `tools:"1"` adds optional `before` (pass through unchanged to history) and `canCompact`.

- `history` optional `before` (inclusive positive entry bound), `query` (literal case-insensitive visible text, 200 UTF-16 units). Returns `{messages,next}` newest first. A batch scans 50 entries, or up to 250 for search. Follow `next` as `before` even on an empty batch; null ends the scan. With `around` (committed decimal ID instead of query or cursor) returns its chronological window. No optional details, queued inputs or raw records.
- `mentions` returns `{rows:[{kind,id,label}]}` from the caller's session people and sessions lists, not a directory. `kind` is agent, person or session. With `refs` instead (JSON string containing 1–8 distinct rows) checks those labels and current agent availability, returning `{readable:true}` or 409. Does not read referenced content.
- `sendRefs` / `steerRefs`: same requestId, text and optional attachments as regular sends, plus `refs`. Server revalidates the rows and constructs typed mention parts after text and files. A stale, inaccessible or renamed selection fails closed. No text fallback.
- `compact` requires Configure and explicit `instructions` (empty or up to 12000 UTF-16 units). Calls Pi's manual compaction and waits. `{accepted:true}` does not guarantee a summary, e.g. if stopped. 409 if unavailable or nothing to compact. Never retry automatically after an uncertain response.

## Management (0.12.0)

`sessions.management` advertises these actions. Each takes an explicit `workspace` UUID except `archivedSessions`. No retries for writes. A stale state can return 409: reload and reconfirm. Name, parent, activity, archive timestamp and cache comparisons are best effort before Pi’s own methods, not atomic conditions on the write.

- `workspaceInfo` returns only `{id,name,kind,parent,restricted,canRename,canArchive}` for a live, present session or project. `renameWorkspace` requires Rename, `expected` (exact old name), `name` (1–200, no control characters). Changes display name, never folder or access.
- `archiveSession` needs `expected` (name) and `parent` and uses the live parent’s Move grant. Refused on projects, active sessions and any non-idle attention. `archivedSessions` returns `{rows}` from the person’s own archive list, sessions only. `restoreSession` checks that list again with `expected`, `parent`, `archivedAt` (decimal milliseconds). These change availability for everyone. No removal, project archive, grant or implicit stop.
- `providers`: session only, `{rows}` from SessionModels intersected with caller-readable ModelProvider. Fixed projections only: ID, display and provider names, sign-in and catalog status, model count, last refresh time, cache preferences, `canRefresh` and `canEdit`. No authorization, account IDs, config, URLs, headers or error details. `refreshProvider` requires `provider`, `expected` (display name), Manage and a live catalog. `providerCache` also requires Manage plus `prior` (`short:1` etc.), `retention` (`short` or `long`), `warm` (`0` or `1`). Settings affect all users of that provider; warming may incur charges and retention support varies by model.
- Successful writes return `{changed:true}`. Credentials, account replacement, provider creation/removal and custom endpoints are not managed by this API.

## Workspace panes (0.13.0)

`sessions.workspaceTools` advertises session workspace browsing. Pass `session`, the current main `conversation`, and `path` (relative, slash-separated; empty for the working folder). The machine and location are resolved under the caller on every request. No client-selected root, absolute paths, hidden entries, dot segments, drive/stream notation or symlinks. Pi’s machine access is authoritative; these extra UI restrictions are not an OS-level filesystem sandbox. Concurrent filesystem changes can invalidate a listing.

- `workspaceFolder` returns `{rows:[{name,directory,size,modified}],cut}`. Up to 1,000 scanned entries per directory and 32 levels, no absolute paths or capabilities.
- `workspaceText` returns `{text}` for text files up to 300,000 bytes. 413 for over-limit and 422 for unsupported content. Never treat text as executable HTML.
- `thread` with `panes:"1"` can list `source:"pi.canvas.board"` with the normal workspace and thing IDs. No board, terminal or Git data is embedded in chat. Pi’s respective views perform their own admission and writes.

## Collaboration (0.14.0)

`sessions.collaboration` advertises the following on the current main `session` and `conversation`:

- `here`: `{send, people: [{name,me}],count}` from Pi’s live SessionHere and the conversation’s Submit grant. Up to 100 names. Not the access list. `watchPanes` accepts optional `here:"1"` to hold SessionPresence for the duration of the foreground long poll. Like a browser leaving, a dropped client can take a short time to disappear.
- `sendPeople`: `text` (1–12,000 UTF-16 units, nonblank), `requestId` (UUID). Only text: no files, structured mentions, prompt expansion or automatic redirection to the agent. Returns `{sent:true}`. Reuse the same ID only for the same send. Visible chat entries appear in thread/history as the person’s words with an author suffix “· To people”. They do not prompt Pi but can be included in the next agent input by Pi Roam itself.
- `sessionPlugins`: `{plugins:[...]}` returns only fixed supported identifiers from the caller’s loaded plugin list; empty without Plugins access. Native clients must independently allowlist pane types and form routes on the selected origin. No executable code, paths, credentials or configuration are returned.
