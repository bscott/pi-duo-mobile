# Duo Mobile

## [0.14.0] - 2027-01-01

- Show Pi chat messages addressed to people, and support explicitly sending plain text to people without starting an agent turn. Pi may receive these messages as context on its next input.
- Optional session presence and discovery of compatible installed session panes under the signed-in caller’s own permissions.

## [0.13.0] - 2027-01-01

- Browse a session’s working folder and read bounded plain-text files through Pi Files, subject to the signed-in person’s access. No writes, arbitrary machine selectors or download links.
- Include readable session-local canvas boards in the artifact list, including boards without a recent Open event. Live Changes, Terminals and Canvas use Pi’s own authenticated views, not new shell or Git endpoints.

## [0.12.0] - 2027-01-01

- Inspect and rename sessions and projects using the caller's workspace permissions. Archive inactive sessions and restore them through the visible archive. No delete or project archive.
- Inspect the session's readable model providers, refresh supported catalogs, and manage provider-wide prompt cache preferences with the existing Manage grant. Never fetch credentials, headers or provider diagnostics.

## [0.11.0] - 2027-01-01

- Page and search committed messages, with surrounding context for selected results. The same visible-text projection excludes private expansions, tool output and summaries.
- Send structured people, Pi and session mentions with an optional file batch. Re-resolve every selection and check agent readability before submission.
- Expose manual context compaction only with Configure. New tools are opt-in; older clients keep their existing wire format.

## [0.10.0]

Pi Duo build 21: the signed-in person’s paged request Inbox (actionable, all open and closed), an optional exact actionable count, and read-only session subagent lists and activity counts. Existing chat and form links keep working. No new mutation endpoints.

## [0.9.0]

Pi Duo build 20: list readable models offered to a session, change the model and its supported thinking level for one conversation with Configure, and inspect last measured context and Pi-reported cost. No default, provider account or credential changes.

## [0.8.0]

Pi Duo build 19: discover live run and message controls by permission, explicitly steer or queue, stop the current conversation, withdraw your pending text, or recover stopped text into a draft. Previous clients keep their existing follow-up behavior. Rich messages stay with Pi Roam so attachments and mentions aren't stripped.

## [0.7.0]

Pi Duo build 18: opt into pending Make, model provider, question and review buttons in chat. Only a request identifier and a fixed UI category are returned. Pi Roam’s own authenticated Inbox form still checks access, handles sign-in and asks the person to confirm. No answering endpoint or push setup required.

## [0.6.0]

Add optional, sign-in-scoped iPhone notifications for new answers, failed runs and actionable Pi requests. `sessions` reports provider availability; `push` manages a profile’s subscription and `pushTest` sends a fixed test. Push is off by default and requires private APNs setup by the app owner. No change required for chat or older clients.

## [0.5.0]

Pi Duo build 14: start outside a project, pick a one-session working folder, or create a project on an authorized device and start there. Added permission-aware start options and directory browsing. Global sessions now return the same empty project ID used to start them. Existing clients can continue using `create`.

## [0.4.0]

Add native file attachments for Pi Duo build 13. `sessions` advertises support; `attach` reserves an upload through Pi Files and `sendFiles` submits native mentions with or without text. Queued and committed messages show filenames, not expanded content. Text-only clients keep using `send`.
Also fixes inbox refresh after sending as a participant invited only to a project or session. No Global membership required.

## [0.3.1]

First standalone GitHub release. Report the companion version in the signed-in inbox, improve request validation, and include self-contained extension tests and setup instructions. Older clients can continue to use the same endpoint.

## [0.3.0]

Add optional session panes: foreground shown events, recent Open cards, Markdown reads and authorized conversation image downloads. No changes required for older clients.

## [0.2.1]

Show the sender’s queued follow-ups in chat and reach further back during long runs. Add a portable starter for third-party native panel authors.

## [0.2.0]

Discover optional Duo v1 panels from live server contributions. Read structured content and invoke scoped actions as the signed-in person. Add opt-in tool, context and model activity markers to chat.

## [0.1.0]

Initial native Duo companion: session status, project picker, session creation, recent messages and text follow-ups.
