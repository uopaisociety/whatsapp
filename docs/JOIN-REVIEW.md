# Reviewing anonymous join activity

Use the Society's private Cloudflare D1 console for web activity and the existing admin SSH access for WhatsApp observations. The public GitHub repository contains no activity data.

## Web activity

In the `uopaisociety-join` database, run:

```sql
SELECT minute_utc, event, source, count FROM join_activity_utc
ORDER BY minute_utc DESC, event, source;
```

Each row is one UTC minute. `redirect` means the Worker supplied the Community invite after verification. `email_redeemed` means a one-time email token was consumed and the Worker prepared the invite. Neither confirms receipt by the browser or membership. `rejected`, `limited` and `unavailable` count the existing instrumented failure branches only. A recognised source is a campaign tag supplied in the link. A forwarded tagged Society link keeps that tag. Missing or unknown tags and the email fallback are labelled `unattributed`. These rows contain no email, IP, account identifier, invite or browser fingerprint.

## WhatsApp observations

With `ENABLE_JOIN_COUNTS=1`, the running rotator counts participant-add notifications for the configured Community and General only. Read the local aggregate without opening a WhatsApp connection:

```sh
cd /opt/aisociety-join/current
sudo -u aisociety env STATE_DIR=/var/lib/aisociety-join /usr/bin/node --import tsx apps/rotator/main.ts join-counts
```

Time comes from the notice and is rounded down to the UTC minute. The columns are minute, scope and number added. An addition is not necessarily a link join. One person may appear in both scopes. Never add the two scopes together as a unique-members total. Notices delivered only to Announcements, missed during downtime, predating startup or arriving over five minutes late are outside coverage. Duplicate recent notice IDs are suppressed in memory. No notice ID or participant data is saved. Empty output means no observations, not proof nobody joined.

## How to compare

1. Find the minute and group of the WhatsApp notice if available.
2. Look at nearby web activity, including email redemptions. A web event after a WhatsApp addition in an earlier minute cannot explain that addition if both clocks are accurate. Events within the same minute cannot be ordered from this data.
3. Record the result as consistent with a handoff, ambiguous, or no nearby observed handoff. A delayed join, forwarded native link or incomplete telemetry may explain a gap. This is not evidence for removing a member.

Minute counts are available for 14 days. Web storage is pruned on heartbeat and WhatsApp storage on startup and every five minutes while running. Infrastructure backups have their own lifecycle. Collection starts at activation; there is no retrospective reconstruction. Existing anti-abuse and confirmed-incident records are separate.
