# Committee switch for WhatsApp admissions

In the **AI Society UoP** Cloudflare dashboard, open **D1**, select **uopaisociety-join**, then **Console**. Only use a committee account authorised to administer this database. There is no public switch or shared admin password on the join page.

| Action | SQL to run |
| --- | --- |
| Require university email | `UPDATE admission_control SET mode='lockdown' WHERE id=1;` |
| Reopen normal joining | `UPDATE admission_control SET mode='normal' WHERE id=1;` |
| Check both reset receipts | `SELECT * FROM admission_status;` |

Each actual mode change invalidates earlier email tokens and requests a reset of the Community and General native links. Repeating the same command is harmless. Existing members stay in place. Committee, WhatsApp approval settings and the permanent Society URL are unchanged.

The public page reads the effective mode on arrival. The Worker checks the current mode before handing out an invite, including when the page was already open. During a transition the page offers email, but no browser or email-token redemption gets an invite until both resets are confirmed. Leave an emailed token unspent and retry if the screen reports a temporary failure. On reopening, normal joining resumes only once the two new reset receipts are in.

The rotator polls approximately every 30 seconds while connected. An offline VPS cannot revoke native links already in circulation. Check the status view until it reads **ready**. If either target stays pending, check the bot's connection and admin role for that target. After an ambiguous reset the bot will re-read the invite without blindly revoking again. If it is still unchanged, an admin can reset that specific target in WhatsApp and the bot will verify the change on its next poll. Do not edit status columns to force a transition through.

| Rolling mail limit | Normal | Lockdown |
| --- | --- | --- |
| Reservations across all addresses per 24 hours | 50 | 200 |
| Burst in two minutes | 10 | 40 |
| Pause after a burst | 15 minutes | 5 minutes |

Both modes retain one request per address per minute, two per address per hour, and a shared-network limit of 100 in ten minutes. Changing modes does not clear usage. Google also limits sending for the Society mailbox. A verified student can still forward the native WhatsApp link. No phone number, WhatsApp message or admin approval is required. The switch is manual; join counts do not trigger it.
