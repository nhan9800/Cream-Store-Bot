# Discord restriction remediation ·28 November2026

## What was verified

The current application reports `bot_quarantined:true`. This is different from an HTTP429 rate limit and from guild upload error400001. Terms/privacy fields are configured. The existing compliance appeal is70229108; only Discord can decide whether to lift its restriction. No token/application replacement is a remedy for active enforcement.

Read-only inspection of the latest50 messages in each of five operational/public channels covered their last24 hours: two announcements, two promotion messages (one owner-approved everyone ping), zero welcomes, four chat posts and three reminder posts from this bot. There were no repeated exact message bodies in that sample. These observations do not establish the historical cause of Discord's quarantine or cover every private channel. Rate diagnostics had observed no429 events since the latest restart (about ten minutes); this is not proof of historical compliance.

## Concrete changes

### Notification policy updated 14 December 2026

- Public bot posts default to silent mentions. In Store 1 only, Cenar Store's `/thongbao` allows a private selection of up to two roles followed by explicit confirmation. Both roles share one guild-wide 24-hour slot persisted in SQLite. Manual everyone/here and raw role or user tags are blocked. Partner retains its posting quota, and the Partner, Boost and price notice commands publish without pinging.
- For new messages sent directly to an open private ticket, a caller can request one explicit mention of the owner recorded in SQLite. The bot checks channel visibility or private thread membership and permits one attempt per ticket every five minutes while the process is running. If the check fails or the ticket is within the cooldown, the message still goes out without a ping.
- Edits, implicit reply notifications, interaction messages and webhooks cannot ping through either runtime client. Keep external one-off publications silent as well. This release does not relax the held application's existing restrictions or the automatic marketing pause.

- Removed unsolicited promotional join DMs and the extra welcome cross-post to general chat. A new member gets one welcome in the configured welcome channel.
- Default mention parsing is off; explicit scoped recipient/role/everyone permissions remain deliberate. Replies do not implicitly ping their author.
- Automated expiry/renewal DMs require the member's own `/nhac-han bat:true` consent. `/nhac-han bat:false` revokes it. Defaults are off; guild/customer consent is separate; WEB orders use Store1's preference. An atomic SQLite claim limits automated attempts to one per24h. Failed/ambiguous sends do not repeat every maintenance tick. Known unsent local rejections can release the claim. Staff reminder routing and transactional order/receipt workflows remain separate.
- A boundary installed on both clients checks current application metadata before scheduled workers start and refreshes every30min. Quarantined apps do not create DMs or send through known DM channels. Error20026 pauses DM requests,50007 respects a recipient block for24h,50001/50013 pause repeated channel-permission failures for5min, and400001 stops repeated file uploads for30min. A401 stops further authenticated REST requests until credentials are corrected and the client is restarted. The caches are bounded.
- Discord.js retains its rate-limit buckets and Retry-After handling. This layer does not rotate accounts, add clients/webhooks, retry429 or increase global concurrency. Health's `discordSafety` exposes only restriction/aggregate counters, not routes, tokens, recipients or message content. `discordRateLimits` remains the previous Store1 diagnostic; the new safety metrics cover both clients.

Reminders/DMs are not marked delivered when locally blocked. Private payment QR uses the existing same-invoice PayOS fallback from PR181. No financial state or existing OAuth consent is migrated or deleted by this remediation; the new table stores only opt-in preferences and attempt/send times.

## Enforcement and a future legitimate migration

Keep the current application and appeal while enforcement is active. Do not replace a token/app to get around the quarantine or guild restriction, and do not transfer OAuth access/refresh tokens to another application. Do not promise that creating another bot removes server-level limits.

After Discord resolves the restriction or explicitly permits a migration, review the intended application ID, guild and minimal role permissions, runtime CLIENT_ID/BOT_TOKEN and OAuth callback/secret together. Retain the databases/backups and a single launcher. Existing button messages/application emoji belong to the original application; another bot cannot edit or take ownership of those messages. Existing member OAuth grants are app-bound and require fresh user consent for a different application. Any eventual switch therefore needs a separate verified migration, not a token-only swap. No replacement application is created/configured by this change.

## Policy references

- [Developer Policy](https://support-dev.discord.com/hc/en-us/articles/8563934450327-Discord-Developer-Policy): explicit permission for contact/account changes, no unsolicited advertising, respect safety restrictions and enforcement.
- [Rate limits](https://docs.discord.com/developers/topics/rate-limits): use the documented response headers/Retry-After and avoid repeated401/403/429 requests.
- [Community Guidelines](https://discord.com/guidelines): spam, inauthentic engagement and enforcement rules also apply to servers/apps.

Code remediation does not guarantee that all shop offerings or staff practices comply with every applicable policy, nor establish why Discord restricted the application. Claims about restriction removal must come from Discord's response and a fresh live check.
