# Sharing the spam registry with another society

AI Society is the only default member. Its local moderator, private Sheet, join flow and invite rotation keep their existing scope. There is no group discovery, public ban feed, new HTTP endpoint or WhatsApp alert. Expansion uses the **same linked moderator account** and an explicit private roster. A separately hosted society bot cannot subscribe to this implementation.

## What triggers action

- The registry of known destinations, curated message fingerprints and exact patterns approved through the existing review process is shared. AI Society keeps its existing 14-day source rule and near-match review. Enrolled partner chats with local moderation use only the obvious signals: a complete confirmed campaign fingerprint or a standalone registered spam URL. These partner rules apply regardless of membership age. Unrelated links, quoted message content, approximate matches and profile details do not start a partner action.
- For an obvious hit, the source first saves a private receipt, requests deletion, and checks the result of removing the sender from its parent Community. To create a shared case it also needs a uniquely corroborated phone identity from the source Community and monitored subgroup. Local deletion is a request; an acknowledgement is not proof every recipient's device removed its notification.
- A new confirmed case schedules checks only in communities accepting cases from that source. Each verifies its scope, the bot's admin role, and an exact match to the listed account. In removal mode it reads membership and roles again immediately before the action. A confirmed number already in a destination can be removed even if the member joined months ago and has never posted there. Admins, protected accounts, unresolvable identities and ambiguous matches are never automatically removed by the shared list.
- Ordinary manual kicks do not add anyone to the list. A separate trusted operator command exists for a **human-confirmed** spam case. It also checks the originating society. No account is listed solely for joining. There is no historical import.

## Expansion checklist

1. Agree with each committee on its monitored chat, Community, trusted sources, evidence, correction process and operator access. The same linked account needs Community and subgroup admin rights for local moderation. Membership alone is insufficient.
2. Keep `SOCIETY_ROSTER` unset for AI Society only. To expand, store a private JSON file outside the checkout. Start from `ops/societies.example.json`, replace the fictional group IDs, and put its absolute path in the service environment. Never commit the actual roster. Duplicate IDs or unknown sources are rejected. Validate with `node --import tsx apps/rotator/main.ts check-roster` using the service environment. The command is offline.
3. Each `acceptFrom` is directional. `policy: "review"` records a private finding only; `"remove"` authorises removal after fresh checks. `localModeration: true` separately authorises monitoring the specified subgroup and taking local action there. `exempt` protects listed account identifiers from incoming shared-list removal. Edit the roster and restart to add or stop a society. A newly enrolled destination checks still-active cases from its chosen sources. Reopening a previous review outcome does not automatically execute a removal.
4. Check the enrolled-community count in the service log. If the roster or case store cannot be opened, the existing AI Society moderator continues without expansion. Do not test a removal on a real student.

## Private records and corrections

The service stores a keyed digest of the confirmed phone, case reference, reason, source, time and outcomes in its private SQLite file. This is **pseudonymous incident data**, separate from anonymous join analytics. Protect the database and its adjacent key together, including any backups. No raw number, roster, message or invite is saved in the shared case list. AI Society's existing incident Sheet still has its own evidence. For partner chats the service keeps a minimal local receipt with a keyed message digest and outcomes; it does not copy their messages or numbers into AI Society's Sheet.

Cases expire after **14 days**; the membership-age rule and this retention period are independent. Duplicate active numbers are not re-enqueued. Checks are scheduled promptly from observed confirmed cases, or on the next service pass for manually recorded cases. Disconnections, identity availability and WhatsApp response times can delay or prevent action. Unattempted checks survive ordinary restarts. An uncertain removal is left for human review and is never replayed automatically. A completed no-match is not a permanent ban or a continuous rejoin watch.

Run the following on the VPS as the service user with the service environment and working directory. They do not open a new WhatsApp socket. The running daemon acts on new entries.

| Command suffix after `node --import tsx apps/rotator/main.ts` | Purpose |
| --- | --- |
| `society-list ai-society` | See recent case IDs, times, reasons and withdrawals without revealing numbers. |
| `society-report SOCIETY` | See that society's partner-local receipts and incoming outcomes. Existing AI Society local receipts stay in its Sheet. |
| `society-add SOURCE CASE_ID` | Record a verified manual case. Supply one international-format number via private stdin, never as a shell argument. Use a unique 16-character lowercase hex reference connected to the committee's evidence. |
| `society-withdraw SOURCE CASE_ID` | Stop pending actions for a mistaken case and list the affected societies and outcomes. Contact the affected committees privately about reinstatement; already completed or in-flight removals cannot be undone automatically. |

Keep these operator commands private. This service does not automatically message other committees or re-add a student. A society operator can review a flagged case with the originating committee using the incident reference.
