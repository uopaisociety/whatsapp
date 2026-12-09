# Committee operations

## Deployment boundaries

Use only the **AI Society UoP** Cloudflare account specified in the Worker configuration. The production D1 database and Turnstile widget belong to that account. The site key is restricted to uopaisociety.github.io. Other repositories under that hostname share its origin, so protect organisation write access.

Worker bindings include DB, LIMIT (600 submissions per minute per public IP at the edge), SESSION_LIMIT (5 verified requests per minute per temporary browser ID), HOST, TURNSTILE_SECRET, SERVICE_KEY and ADMIN_KEY. The last three are secrets. Generate two independent random 32-byte signing keys and store them as hex. The service receives only SERVICE_KEY. A trusted operator uses ADMIN_KEY for aggregate stats. Configure DISCORD_WEBHOOK as an optional Worker secret for alerts. Without it, the five-minute cron performs retention cleanup only. No alerts are sent until configured.

Use the manual Worker workflow with a Society-scoped CLOUDFLARE_API_TOKEN in the protected society-cloudflare environment. Restrict deployment environments to main and reviewers. Provision secrets separately. Do not run migrations against any other account. The [organisation website](https://github.com/uopaisociety/uopaisociety.github.io) owns the Pages deployment. The published fallback offers email and UPSU membership while the Worker is offline.

The website sends Turnstile a random browser ID as cData, reused for ten minutes when storage works. The Worker uses only the value returned by Siteverify and accepts challenges up to two minutes old. It forwards the Cloudflare client IP to Siteverify. Neither ID nor IP is written to D1. The limited counter records session throttling. Limits are approximate per edge location. Clearing storage or using another browser can change the ID. A shared gateway can still hit the flood limit. Never allowlist a campus network. Publish the website before requiring cData in the Worker.

## Linux service

Prerequisites are Linux with systemd, Node 22.22.1 at /usr/bin/node, curl, tar, openssl, sudo and runuser. From a trusted clean release run `sudo bash ops/install.sh`. The installer verifies pnpm integrity, installs locked production dependencies under a dedicated user, tests the release, switches the current symlink and leaves the running process alone. For later updates, stop rotation outside its scheduled window and restart only after checking the new version. To roll back, repoint current to the previous verified release and restart. The manual release workflow builds the deployable archive, which contains no credentials. Never give CI a general-purpose root SSH key.

The root-owned /etc/aisociety-join/service.env must have group aisociety and mode 0640. Include WORKER_URL, SERVICE_KEY, COMMUNITY_JID, TEST_COMMUNITY_JID and ENABLE_ROTATION from the example. Leave the last three empty initially. No ADMIN_KEY is needed here. Keep /var/lib/aisociety-join private (0700). It contains the linked-device credentials, Signal keys and latest invite. Use encrypted storage and backups. Do not copy this directory into a repository, log, or ticket.

## Pair and inspect without a reset

Use a private interactive SSH terminal. Run only one WhatsApp client for the session. The console refuses to run while systemd is active.

1. Run `sudo /opt/aisociety-join/console pair`. On the spare phone open WhatsApp → Linked devices → Link a device. Scan the terminal QR privately. Pairing does not reset an invite.
2. Run `sudo /opt/aisociety-join/console list`. Find the disposable parent Community. Give the spare account Community admin privileges in that test Community.
3. Use sudoedit on /etc/aisociety-join/service.env to set COMMUNITY_JID to the disposable parent ID. Keep ENABLE_ROTATION empty.
4. Run `sudo /opt/aisociety-join/console inspect`. Confirm the displayed subject and admin check. No link is printed. If access fails, check phone and linked identity, Community permissions, and upstream Baileys support. Do not substitute an announcement group.

## Only after explicit permission to invalidate the test invite

Record the old test link privately and keep a second test phone available to check notifications. Set TEST_COMMUNITY_JID to the same disposable ID and keep ENABLE_ROTATION empty. Run `sudo /opt/aisociety-join/console reset-test TEST_ID` substituting the real disposable ID. The console requires typing RESET followed by that ID. Confirm the old link fails, the replacement works, the correct Community opens, and observers see no unwanted notifications or system messages. Repeat only with permission. On an ambiguous result inspect the phone before trying again. The test command never publishes an invite.

## Production activation

Only after the live acceptance checks and committee approval, clear TEST_COMMUNITY_JID, set COMMUNITY_JID to the real parent and run inspect again. Set ENABLE_ROTATION to that exact production ID. Create /etc/aisociety-join/rotation.enabled as root and run `sudo systemctl enable --now aisociety-join`. Check logs with `journalctl -u aisociety-join` and check the health URL. Verify the current invite is appropriate to publish. A leaked initial invite should be reset with approval before rollout.

After confirming readiness, run the website repository�s Pages workflow and test on a phone. Replace every public WhatsApp link and QR with https://uopaisociety.github.io/join/. Old printed WhatsApp QRs cannot be redirected once revoked. The service will not automatically remove existing members or control separate subgroup links.

## Recovery and monitoring

- Stop with `sudo systemctl disable --now aisociety-join` and remove the enable marker to prevent starts. Stopping does not revoke a link. To pause redirects immediately run `UPDATE current_invite SET status='offline', code=NULL WHERE id=1;` on the Society D1 database **after stopping the service**.
- For an authorised emergency rotation send SIGUSR2 to the active main process using `sudo systemctl kill --kill-whom=main --signal=SIGUSR2 aisociety-join`. The next loop checks current state first. A changed code or pending upload is reconciled before another reset is allowed.
- If an uncertain reset still shows the old code, joins stay paused. Check the phone, resolve permission issues, and have an authorised admin reset once manually if needed. A newly observed code resumes publication. Never delete the journal to force a retry.
- If logged out, stop the service, unlink the old device from the spare phone, securely quarantine the old session database, and pair again. Do not share QR codes. Recheck admin access and publication state before restarting.
- The Worker refuses to redirect after 24 hours plus a 30-minute grace period from the last observed code change. WhatsApp itself can keep accepting the old link if the reset failed. A missing heartbeat for 15 minutes or a prolonged outage triggers the optional webhook. Verify with `pnpm rotator stats` from a trusted workstation with the local admin key. Stats omit invitation codes. Rotate signing keys in both locations after suspected disclosure.
- Nonces expire after five minutes, daily counts and rotation records after 90 days. Verify provider logging settings independently. Never enable request body, credential or invite logging.

## Referral counts

The direct website flow sends an application/json Accept header on the existing form-encoded POST. A valid challenge returns the current WhatsApp URL only to the configured website origin, with caching disabled. Older forms still receive a 303 redirect. Never log the response body.

Signed stats contain daily totals and source buckets for redirect, rejected and unavailable. Example buckets include redirect:instagram and redirect:linktree. Use either total rows or source rows to avoid double counting. Only instagram, linktree, website, upsu, qr and luma are recognised. Missing or unknown values become direct. Values describe verification outcomes and handoffs, not confirmed membership. Blocked scripts, challenge abandonments and rate-limited visits do not count as successful handoffs.

## University email fallback

The Society owns the AI Society WhatsApp Invites Apps Script. Use apps/mail/Code.gs as the template. Keep MAIL_KEY for hashing email tokens and recipients. Rotating it invalidates outstanding links. Use an independent 32-byte random lowercase hex MAIL_HMAC Worker secret for signing. Store the /exec URL as MAIL_URL and preserve all three secrets on deployment. Deploy as the Society mailbox with Anyone access so the Worker can POST. Keep script projects and the log restricted to the Society account.

Both scripts use verify_ from apps/mail/Code.gs. Use scope mail and a 2048-byte limit for invites, moderation and 300000 for the log. The moderation signing key is HMAC-SHA256 of apps-v1:moderation under the VPS SPAM_LOG_KEY, encoded as lowercase hex. Each project stores only its own signing key in HMAC_V1 in Script Properties. Use the SHA-256 hex digest of that signing key string without a newline as the provisioning pin. Set HMAC_V1 directly or provision once via HTTPS POST with the sole field provision containing the pinned key. Never follow redirects with the POST body. Provisioning cannot overwrite an existing key or invoke either business operation. For rotation update the pin and property under the Society account and replace the corresponding backend secret. Never commit keys, deployment URLs or personal data.

signedPost signs the version, scope, millisecond timestamp, random nonce and exact JSON payload joined with newlines. Requests expire after 60 seconds with at most five seconds of future clock skew. A script lock protects the persistent nonce check. Invalid requests can still consume Google execution quota. A signed ping returns ready without sending mail or accessing the Sheet. Check the response body even on HTTP 200. Update existing deployments in place and retire any legacy endpoints.

Apply 0002_mail.sql before deployment. Only keyed hashes and timing/usage data are kept in mail_links. Cleanup runs every five minutes for rows older than 24 hours. Google processes the address and email for delivery. Never log payloads. The Worker reserves one attempt per minute and two per rolling hour per address and 50 per rolling 24 hours overall. The existing 100 per ten minutes per IP guard remains in place for shared networks. Ten accepted requests within two minutes across all networks pause new sends for 15 minutes from the last accepted request. Blocked requests cannot extend the pause. Redemption and the normal Turnstile route have independent edge limits and remain available. For events, review expected fallback demand in advance and revert any approved temporary increase afterwards. Failed sends count too. Requests can reach the public email endpoint independently of the widget. The domain restriction proves mailbox access on redemption, not student status. An ordinary GET cannot redeem a link. Only a confirmation POST consumes the token, which expires in 15 minutes. A successful redemption still reveals the daily WhatsApp URL to the recipient.

## Optional General chat moderation

Disabled by default. Leave SPAM_DELETE_GENERAL_JID empty unless automatic deletion and Community removal have been approved and the exact linked General chat ID has been verified. The paired account must remain an admin in General. The rule only examines incoming notify events up to five minutes old, excluding history requests. Only authored text and captions count. It compares SHA-256 hashes of the WhatsApp host and case-sensitive destination path against the reviewed registry snapshot. Changes to the Google Doc require a new reviewed snapshot. No URL is opened.

On a match the service checks the parent and subgroup metadata and the sender's Community join_time. Missing or conflicting identity, role or timing information skips deletion. Only non-admin messages from the first 72 hours are eligible. The bot checks both memberships concurrently and commits evidence to private STATE_DIR/moderation.sqlite before requesting deletion. A failed local write prevents enforcement. Membership and permissions are checked again before Community removal. A background process retries signed Sheet delivery with backoff, including after restart. A lost acknowledgement is deduplicated by incident ID. Enforcement is never retried by this queue. Interrupted incidents remain pending for human review. Successful delivery clears local evidence, and undelivered records expire after 30 days. Monitor Spreadsheet delivery deferred warnings. The timing log measures local receipt to deletion request, excluding WhatsApp delivery and device processing. The restricted Sheet holds the evidence and available sender number. Only the Sheet receives incident details and outcomes. No WhatsApp alerts are sent. Set SPAM_LOG_URL and SPAM_LOG_KEY alongside SPAM_DELETE_GENERAL_JID. Messages predating listener startup are ignored. No report is sent to WhatsApp. Local logs omit message text and participant IDs. Clear the setting and restart to disable. Run the local tests with mocked sockets only.
