# Direct push notifications

This is optional, **not a hosted push relay**. The Pi sends visible alerts directly to Apple over outbound HTTP/2. It needs no inbound port or additional public address. No Apple key ships with the plugin. Installing Duo Mobile on a Pi **does not** give that Pi permission to send notifications to an app it doesn't own.

## For the app owner only

Use this on a private, trusted Pi you administer, with a key for your **own** app and bundle ID. Never send an Apple key to another Pi administrator, install it on an untrusted host, include it in client code or put it in Git. Server plugins and processes with the same OS account must be trusted. For a public multi-tenant rollout use a separate authenticated provider service instead of distributing keys.

1. In Apple Developer, enable **Push Notifications** on the **iOS app** identifier. Regenerate profiles and build with the push entitlement. This provider uses **production** (TestFlight or App Store), not the development sandbox.
2. Create a **Production**, **Topic Specific** Apple Push Notifications service key with **only that iOS bundle ID** selected. Record its Key ID and your developer Team ID. Keep the one-time download in protected storage; this is not an App Store Connect API key.
3. In the Pi's private **data directory** (not the plugin checkout), create `duo-apns/` with mode `0700`. As the account running Pi, place the unencrypted Apple PKCS#8 signing file there as `key.p8`, and create `provider.json` with the following fields, replacing the placeholders. Both must be owner-only regular files (`0600`), not links. Secure any backups as secrets.

   ```json
   { "keyId": "<Key ID>", "teamId": "<Team ID>", "topic": "<iOS bundle ID>" }
   ```

4. Load the plugin or restart it after changes. Missing, unreadable or malformed files disable push, not chat. Allow outbound TLS to `api.push.apple.com:443`. The capability flag indicates local configuration, **not** successful authorization with Apple.
5. Connect by device link and opt in on the iPhone. Send a test; after Apple accepts it, check iOS notification permissions, Focus and pairing settings if it doesn't appear. Apple usually shows an alert on the unlocked iPhone, or on the unlocked paired watch when the phone is locked or asleep. No separate watch token or watch key is needed.

To turn off the provider, remove the configuration from the data directory and reload the plugin. Remove `duo-mobile-push.json` while the plugin is stopped to forget all registrations. Revoke the key at Apple immediately if compromised; use a replacement key to resume. Revoke the device sign-in on Pi if a phone is lost. An alert already accepted by Apple cannot be recalled.

## What leaves the Pi

Apple receives the device token, topic, a generic alert, its event kind, an instance UUID and a session or request ID for routing. No titles, chat text, tool output, request form contents, server origins or Pi sign-in credentials are included. Test alerts expire after a minute, activity alerts after ten. Pending alerts of the same kind for the same instance and destination may be coalesced. Delivery is best effort; open Pi for current state. See [API.md](API.md) for subscription, rate limit and event details.
