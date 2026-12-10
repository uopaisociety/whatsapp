import { classify, fingerprint, type Print } from './campaigns';
import type { Review, Action } from './review';
import { createHash } from 'node:crypto';
import {
    getBinaryNodeChild,
    getBinaryNodeChildren,
    jidNormalizedUser,
    normalizeMessageContent,
    type WASocket,
    type WAMessage,
    type BaileysEventMap,
} from 'baileys';

// Registry snapshot 2026-12-09. Keep spam destinations out of the public repo.
const registry = new Set([
    'c49d722d9a01751cb3eadc523360b6f0561ee42c229f1706d6765ab7028135d5',
    'b60e7ea8ef15fe3b12ad2071e7f32bbb4784c6f7d90955c87bf91e8201dda4f6',
    '293cb72c146e919ecf6109fc6afc49c3e4742acab718fd6330a5f3fb6c964393',
    '71f4f4cae190e7fda498814a67a2749ed0637ca6137cb30c5d50793f629e3795',
    '598cadb4fa8ebc36674f0b30f2820000bdb6b3aec3349c98d2c0a7e89ef7fd6b',
    'f109eae747b38a96629d6bc74b8f79f603c8b8fb8a84031e29724059b1b92131',
]);
function destination(text: string, hashes: ReadonlySet<string> = registry) {
    // Match a complete WhatsApp destination, never a substring of an unrelated URL.
    const links =
        /(?:^|[\s([<{"'“‘*~:：,])(?:https?:\/\/)?(chat\.whatsapp\.com|wa\.link|wa\.me)\/(\+?[a-z0-9_-]+)\/?(?=[?#\s)\]}>"'”’*~]|[.,!:;]+(?:\s|$)|$)/gi;
    for (const match of text.matchAll(links)) {
        const key = match[1].toLowerCase() + '/' + match[2];
        if (hashes.has(createHash('sha256').update(key).digest('hex'))) return key;
    }
    return undefined;
}
export function registered(text: string, hashes: ReadonlySet<string> = registry) {
    return !!destination(text, hashes);
}
const windowSeconds = 14 * 86400;
export type ModerationSocket = Pick<WASocket, 'user' | 'query' | 'sendMessage' | 'communityParticipantsUpdate'>;
export type SpamReason = 'exact-campaign'|'registered-link';
export type ConfirmedIncident = { id:string; sent:number; phone:string; reason:SpamReason };
export async function metadata(sock: ModerationSocket, id: string) {
    // Baileys groupMetadata drops join_time. Only inspect it for a registry hit.
    const response = await sock.query({
        tag: 'iq',
        attrs: { type: 'get', xmlns: 'w:g2', to: id },
        content: [{ tag: 'query', attrs: { request: 'interactive' } }],
    });
    const group = getBinaryNodeChild(response, 'group');
    if (!group || ![id, id.split('@')[0]].includes(group.attrs.id)) return;
    return group;
}
export function unixSeconds(raw: string) {
    if (!/^\d{10}(?:\d{3})?$/.test(raw)) return NaN;
    return raw.length === 13 ? Math.floor(Number(raw) / 1000) : Number(raw);
}
function body(m: WAMessage) {
    const c = normalizeMessageContent(m.message);
    return (
        c?.conversation ||
        c?.extendedTextMessage?.text ||
        c?.imageMessage?.caption ||
        c?.videoMessage?.caption ||
        c?.documentMessage?.caption ||
        ''
    );
}
export function moderator(
    sock: ModerationSocket,
    parent: string,
    general: string,
    review: Review,
    hashes: ReadonlySet<string> = registry,
    enabledAt = Math.floor(Date.now() / 1000),
    seeds: Print[] = [],
    confirmed?: (incident:ConfirmedIncident)=>Promise<void>,
    partner = false,
) {
    const seen = new Set<string>();
    return async function handle({
        messages,
        type,
        requestId,
    }: BaileysEventMap['messages.upsert']): Promise<void> {
        if (
            type !== 'notify' ||
            requestId ||
            general === parent ||
            !/^\d+(-\d+)?@g\.us$/.test(general)
        )
            return;
        if (messages.length > 1) {
            for (let i = 0; i < messages.length; i += 8)
                await Promise.all(
                    messages.slice(i, i + 8).map((msg) => handle({ messages: [msg], type })),
                );
            return;
        }
        for (const msg of messages) {
            const received = performance.now();
            const { key } = msg;
            if (
                key.remoteJid !== general ||
                key.fromMe ||
                !key.id ||
                !key.participant ||
                msg.messageStubType ||
                seen.has(key.id)
            )
                continue;
            const sent = Number(msg.messageTimestamp);
            const now = Math.floor(Date.now() / 1000);
            if (
                !Number.isSafeInteger(sent) ||
                sent > now + 30 ||
                sent < enabledAt ||
                sent < now - 300
            )
                continue;
            try {
                const text = body(msg);
                const matched = destination(text, hashes);
                const hit = matched ? undefined : classify(text, review.approved, seeds);
                if (!matched && !hit) continue;
                const digest = hit?.kind==='exact' ? hit.print.digest : matched && (partner||confirmed) ? fingerprint(text)?.digest : undefined;
                const bare = matched && !/\s/u.test(text.trim()) && text.trim().replace(/^https?:\/\//i,'').split(/[?#]/,1)[0].replace(/\/$/,'').toLowerCase()===matched.toLowerCase();
                const reason:SpamReason|undefined = digest && (seeds.some(s=>s.digest===digest)||review.approved?.has(digest)) ? 'exact-campaign' : bare ? 'registered-link' : undefined;
                if (partner && !reason) continue;
                seen.add(key.id);
                if (seen.size > 512) seen.delete(seen.values().next().value!);
                const own = [sock.user?.id, sock.user?.lid]
                    .filter(Boolean)
                    .map((x) => jidNormalizedUser(x!));
                const sender = [key.participant, key.participantAlt]
                    .filter(Boolean)
                    .map((x) => jidNormalizedUser(x!));
                if (sender.some((id) => own.includes(id))) continue;
                const [chat, community] = await Promise.all([
                    metadata(sock, general),
                    metadata(sock, parent),
                ]);
                if (
                    !chat ||
                    getBinaryNodeChild(chat, 'linked_parent')?.attrs.jid !== parent ||
                    getBinaryNodeChild(chat, 'parent') ||
                    getBinaryNodeChild(chat, 'default_sub_group')
                )
                    continue;

                if (!community || !getBinaryNodeChild(community, 'parent')) continue;
                const member = (group: typeof chat, ids: string[]) => {
                    const matches = getBinaryNodeChildren(group, 'participant').filter(
                        ({ attrs: a }) =>
                            [a.jid, a.phone_number, a.lid].some(
                                (x) => x && ids.includes(jidNormalizedUser(x)),
                            ),
                    );
                    return matches.length === 1 ? matches[0].attrs : undefined;
                };
                const me = member(chat, own),
                    user = member(chat, sender),
                    profile = member(community, sender);
                if (
                    !me ||
                    !['admin', 'superadmin'].includes(me.type) ||
                    !user ||
                    user.type ||
                    !profile ||
                    profile.type
                )
                    continue;
                // A conflicting alternate ID must never connect two different people.
                const aliases = (p: typeof user) =>
                    [p.jid, p.phone_number, p.lid]
                        .filter(Boolean)
                        .map((id) => jidNormalizedUser(id));
                const generalIds = aliases(user);
                const communityIds = aliases(profile);
                if (
                    !generalIds.includes(sender[0]) ||
                    !generalIds.some((id) => communityIds.includes(id))
                )
                    continue;
                const joined = unixSeconds(profile.join_time);
                if (
                    !Number.isFinite(joined) ||
                    sent < joined ||
                    (!partner && (sent - joined >= windowSeconds || now - joined >= windowSeconds))
                )
                    continue;
                const id = createHash('sha256')
                    .update([general, key.participant, key.id].join('|'))
                    .digest('hex')
                    .slice(0, 16);
                const phone = [...communityIds, ...generalIds].find((x) =>
                    /^\d+@s\.whatsapp\.net$/.test(x),
                );
                const target = profile.jid;
                if (
                    !target ||
                    !communityIds.includes(jidNormalizedUser(target)) ||
                    !['admin', 'superadmin'].includes(member(community, own)?.type || '')
                )
                    continue;
                const recorded = await review.record({
                    id,
                    sent,
                    age: Math.floor((sent - joined) / 60),
                    sender: phone
                        ? '+' + phone.split('@')[0]
                        : 'WhatsApp ID ' + target.split('@')[0],
                    url:
                        matched ||
                        (hit?.kind === 'review'
                            ? 'Similar message • review only'
                            : 'Exact message fingerprint'),
                    ...(hit?.kind === 'review' ? { candidate: hit.print.digest } : {}),
                    text,
                });
                if (!recorded) continue;
                if (hit?.kind === 'review') {
                    await review.update({ id, deletion: 'Review only', removal: 'Skipped' });
                    continue;
                }
                const outcome: Action = {
                    id,
                    deletion: 'Deletion unconfirmed',
                    removal: 'Skipped',
                };
                let verifiedPhone: string | undefined;
                try {
                    if (
                        profile.type ||
                        user.type ||
                        (!partner && Math.floor(Date.now() / 1000) - joined >= windowSeconds)
                    )
                        throw Error('No longer eligible');
                    const elapsed = Math.round(performance.now() - received);
                    const deleted = await sock.sendMessage(general, { delete: key });
                    if (!deleted?.key?.id) throw Error('Deletion not submitted');
                    outcome.deletion = 'Deletion requested';
                    console.info('Moderation receive-to-delete request ms', elapsed);
                    // Recheck current roles and membership before removing anyone.
                    const [latest, live] = await Promise.all([
                        metadata(sock, parent),
                        metadata(sock, general),
                    ]);
                    const person = latest && member(latest, sender);
                    const participant = live && member(live, sender);
                    if (
                        !latest ||
                        !live ||
                        !getBinaryNodeChild(latest, 'parent') ||
                        getBinaryNodeChild(live, 'linked_parent')?.attrs.jid !== parent ||
                        !person ||
                        person.type ||
                        person.jid !== target ||
                        person.join_time !== profile.join_time ||
                        !participant ||
                        participant.type ||
                        participant.jid !== user.jid ||
                        ![live, latest].every((g) =>
                            ['admin', 'superadmin'].includes(member(g, own)?.type || ''),
                        ) ||
                        (!partner && Math.floor(Date.now() / 1000) - joined >= windowSeconds)
                    )
                        throw Error('Membership changed');

                    outcome.removal = 'Removal unconfirmed';
                    const results = await sock.communityParticipantsUpdate(
                        parent,
                        [target],
                        'remove',
                    );
                    if (
                        results.some(
                            (r) =>
                                r.status === '200' &&
                                r.jid &&
                                communityIds.includes(jidNormalizedUser(r.jid)),
                        )
                    ) {
                        outcome.removal = 'Removed';
                        // Cross-society matching requires the same unambiguous phone identity
                        // on both fresh source membership records. Never trust a message alias alone.
                        const phones = (a: typeof user) => [...new Set(aliases(a).filter(x=>/^\d+@s\.whatsapp\.net$/.test(x)))];
                        const ca=phones(person), ga=phones(participant);
                        if (ca.length===1 && ga.length===1 && ca[0]===ga[0] && phone===ca[0]) verifiedPhone=ca[0];
                    }
                } catch {
                    console.warn('Moderation action incomplete', id);
                }
                try {
                    await review.update(outcome);
                    if (confirmed && verifiedPhone && reason && outcome.removal==='Removed')
                        await confirmed({id,sent,phone:verifiedPhone,reason});
                } catch {
                    console.warn('Review update failed', id);
                }
            } catch {
                console.warn('General: moderation check or deletion failed.');
            }
        }
    };
}
