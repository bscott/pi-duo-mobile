# Duo Mobile

**Duo Mobile** (`bscott.duomobile`) connects the native **Pi Duo** iPhone app to your own [Pi Roam](https://pi.dev/) server. It provides session lists, chat with attachments, Home Screen widget data, native extension panels and session panes for documents and images.

This repository is the **server plugin only**. It does not include the iOS app or grant access to its private TestFlight. Using Pi Roam in your phone's browser instead? [Duo Mode](https://github.com/bscott/pi-duo) is a separate layout plugin. Neither plugin requires the other.

## Install

On the computer running Pi Roam, have the **Pi owner** run the following with Pi Roam running. Tested against Pi Roam 1.12.0. Git must be available on the server.

```sh
pi-roam plugin install git:github.com/bscott/pi-duo-mobile@v0.14.0
```

Review the source and confirm the installation. In **This Pi → Plugins**, check that **Duo Mobile** is enabled. Keep the built-in Sessions, Harness, Coding, Model providers, Files and Mentions plugins enabled. Chat needs no separate web server, port or API key. If you already installed a local copy, update that installation instead of adding a second source.

This command pins a release. To upgrade, review the [changelog](CHANGELOG.md) and install the new tag using the same command with its version. To disable the plugin, use the Plugins page or `pi-roam plugin off bscott.duomobile`.

## Connect an iPhone

1. Make sure the phone can reach your Pi at its trusted, direct HTTPS address. A localhost address on the server won't work from the phone.
2. In Pi Roam, open **Your settings → Sign-ins and security → Sign in another device**.
3. Copy the one-time link without opening it. Paste it into **Pi Duo → Connect your Pi**, verify the hostname and tap **Connect**. Never paste this link into chat or a GitHub issue.
4. To revoke access, remove the sign-in in Pi Roam's security settings. Disabling the plugin does not revoke sign-ins.

If Pi Duo cannot find the plugin, confirm that it was installed on the same Pi as the sign-in link. If a session is missing, check the signed-in person's access in Pi Roam. An empty Extensions list is normal until you install a compatible provider.

## Requests and subagents

In Pi Duo build 21, open **Requests** from Sessions or the chat title to review requests across the selected Pi. The badge counts requests Pi says you can act on, not failed sessions or other people’s requests. Switch between **For you**, **Open** and **Closed**. The list shows categories, places, times and status, not the contents of a form. Tap to open Pi’s authenticated detail. Pi checks permission and current state again. Nothing is automatically submitted.

Use the session title → **Subagents** to see current and archived agents, working status and recent visible messages. This view cannot start, stop, message or archive an agent. Drafts and run controls in the main chat are unchanged.

## Model and usage

In Pi Duo build 20, tap the model in chat or choose **Model & usage** under the session title. Select a model and supported thinking level, then apply the change to this conversation. This is a shared setting, not a personal preference. Only callers with Configure can change it. A request already in flight can still use the previous model. Provider accounts, keys and defaults stay in Pi Roam.

Context is the latest measurement available in the recent conversation, not a running estimate. Session cost includes subagents; amounts are Pi’s reported USD estimates, not an invoice. Missing readings are not assumed to be zero.

## Optional notifications

Push is **off by default**. It requires a compatible Pi Duo build and [direct APNs setup](APNS.md) by the iOS app owner on a trusted Pi. Most installations won’t have those credentials. Don’t request, share or install someone else’s Apple signing key. Chat and widgets work without push.

On a configured Pi, connect by a direct sign-in link. Choose which alerts to receive on this phone: new final answers, failed runs or new approvals and questions you can answer. A test alert checks whether Apple accepts a notification for the registered phone. Delivery is best effort. The plugin checks for changes about every ten seconds while subscribed; brief events can be missed. It doesn’t send a backlog on restart.

Alerts use generic wording. Apple receives the device token, event type, local profile ID and a routing ID (session or request), not your Pi address, titles, messages, question text or failure details. The plugin keeps the token and subscription in the Pi’s private data directory, never the sign-in bearer. Turn notifications off in Pi Duo to unregister. If you’ve lost the phone, revoke its sign-in in Pi Roam; alerts already handed to Apple may still arrive.

## Start a session

In Pi Duo build 14 or later, **No project** starts at Global. Use your normal defaults or choose an online device and an existing folder just for this session. **New project** saves the device and folder for future sessions. Choose whether to inherit access from Global or make the project private. After creation the project stays saved even if you cancel before starting a session.

**This device** means the Pi server, not the phone. The picker shows devices where you have Use at Global. Browse from the home folder or enter a full path and tap **Go**. The picker lists directories, not file contents. An unavailable device cannot be selected. If you were invited to a project only, you can still start sessions there where granted.

## What access does it have?

The plugin adds one authenticated route to Pi Roam. Requests run as the signed-in person, not as an administrator or agent. The app can read visible sessions and send messages or create sessions where granted. Recent chat excludes private reasoning, expanded mentions, tool arguments, raw tool text and compaction summaries. Optional activity markers, authorized images and document text are separate. The plugin does not retrieve HTML widget source.

With Pi Duo build 13 or later, you can attach up to six files per message (16 MiB each, 32 MiB total). As in the web composer, files upload to the session’s machine through Pi Files. Sending shares their names as mentions and can make their contents available to the agent. Uploaded files may remain on that machine even if you don’t send the message. Treat upload links as secrets.

Install only trusted plugins: they run on the server. Never post device links, tokens, private transcripts or screenshots of sensitive data in a bug report. See [SECURITY.md](SECURITY.md) for private reporting.

## Build a native extension

Any author can supply declarative panels without changing the iOS app. From a checkout of this repository, run:

```sh
node starter.mjs ../field-notes example.field-notes
```

This creates a standalone read-only example with its own README. It does not install anything. See the [panel contract](duo-panel.ts) and [API guide](API.md) for grants, commands, and session panes.

## Development

Use Node.js 26.15.1 or newer and npm. The tests run temporary Pi servers with a simulated model provider; no model account or phone is required.

```sh
git clone https://github.com/bscott/pi-duo-mobile.git
cd pi-duo-mobile
npm ci --ignore-scripts
npm run check
npm test
```

To work from a checkout **instead of** installing from a Git tag, run `pi-roam plugin install "$PWD"` in that checkout. After edits, run the checks and `pi-roam apply`.

[MIT license](LICENSE) · Independent community plugin, not an official Pi Roam release.

## Pending requests

Build 18 can show a **Make…** or **Review…** button in the chat that raised a request, even without notifications. The full form belongs to Pi Roam. For a model provider, finish sign-in and return to that same form to press **Make**. The companion never forwards the fields, answers, sign-in codes or credentials in the chat API.

## Run controls

Build 19 can steer at the next step, queue a follow-up, stop a run, and take your own pending text back for editing. Stop affects the shared conversation, not only your phone. Stopped text can be reclaimed once from any of your devices. Use the Pi Roam web composer for rich drafts. The server checks the current caller’s grants on every operation.

### Conversation tools (0.11.0)

Browse older messages or search one conversation. Results and surrounding messages are limited to the standard mobile transcript. A person can add up to eight structured references from their session's people list, its own Pi and other sessions they can see. Session references require the agent to have access too; choosing one never grants access. Manual `/compact` uses Pi's existing Configure permission. It can use model tokens and affects the shared conversation. No client-side command runs just by reading a message.

### Management (0.12.0)

Manage names, archive idle sessions and restore sessions from Pi Duo. Renaming a project does not change its folder. Archiving affects everyone, including other devices, and makes session contents unavailable until restored. No delete, permission editing, moves or project archiving. Provider management is scoped to providers available to a session and readable by its user. Cache changes are provider-wide, not local preferences. Keeping a prompt cache warm can incur model charges. Use Pi’s own provider UI for credentials and accounts.

### Workspace panes (0.13.0)

Browse the main session’s current working folder and read small text files. This is a convenience view of Pi Files: the caller’s existing Files and session permissions apply. Use a dedicated project folder with appropriate machine grants, not a folder containing credentials. Readable boards are listed with other session artifacts. Pi Duo uses the installed Pi Roam Changes, Terminals and Canvas plugins for live interactions; no command runner, Git shell or terminal token endpoint is added to Duo Mobile.

### Collaboration (0.14.0)

**People here** shows who has a session open, not everyone who can read it. Chat to people is part of the session transcript. It does not start an agent turn, but Pi may see it when next prompted. It is not a private message. Current Duo clients advertise presence while viewing a session, just like the web client.

**Session plugins** uses the caller’s own Plugins access (normally owner only) to find compatible, loaded side panes. Other people can still use people chat where they have Send. The installed Pi views enforce their own permissions; discovery never installs plugins, runs an action, grants access or discloses the rest of the inventory.
