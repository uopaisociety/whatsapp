import { z } from 'zod';
import {
    getBinaryNodeChild,
    getBinaryNodeChildren,
    jidNormalizedUser,
    type BinaryNode,
} from 'baileys';
import { metadata, type ModerationSocket } from './moderation';
import type { Ledger, ListedCase } from './society-ledger';

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const group = z.string().regex(/^\d+(?:-\d+)?@g\.us$/);
const account = /^\d+@(?:lid|s\.whatsapp\.net)$/;
const row = z
    .object({
        name: slug,
        community: group,
        general: group,
        localModeration: z.boolean(),
        acceptFrom: z.array(slug).default([]),
        policy: z.enum(['review', 'remove']).default('review'),
        exempt: z.array(z.string().regex(account)).default([]),
    })
    .strict();
export type Society = z.infer<typeof row>;
export function roster(raw: string, parent: string, general: string): Society[] {
    const all = z
        .object({ version: z.literal(1), societies: z.array(row).min(1) })
        .strict()
        .parse(JSON.parse(raw)).societies;
    const names = all.map((s) => s.name),
        ids = all.flatMap((s) => [s.community, s.general]);
    const home = all.find((s) => s.name === 'ai-society');
    if (
        !home ||
        home.community !== parent ||
        home.general !== general ||
        !home.localModeration ||
        new Set(names).size !== names.length ||
        new Set(ids).size !== ids.length ||
        all.some((s) =>
            s.acceptFrom.some(
                (n) =>
                    n === s.name || !all.some((other) => other.name === n && other.localModeration),
            ),
        )
    )
        throw Error('Invalid home, duplicate scope or invalid trust relationship');
    return all;
}

const norm = (id: string) => jidNormalizedUser(id);
const aliases = (a: Record<string, string>) =>
    [a.jid, a.phone_number, a.lid].filter(Boolean).map(norm);
const members = (g: BinaryNode, ids: string[]) =>
    getBinaryNodeChildren(g, 'participant')
        .map((p) => p.attrs)
        .filter((a) => aliases(a).some((x) => ids.includes(x)));
const isAdmin = (a: Record<string, string>) => a.type === 'admin' || a.type === 'superadmin';
async function inspect(sock: ModerationSocket, dst: Society, e: ListedCase, ledger: Ledger) {
    const [p, g] = await Promise.all([metadata(sock, dst.community), metadata(sock, dst.general)]);
    if (
        !p ||
        !g ||
        !getBinaryNodeChild(p, 'parent') ||
        getBinaryNodeChild(g, 'parent') ||
        getBinaryNodeChild(g, 'default_sub_group') ||
        getBinaryNodeChild(g, 'linked_parent')?.attrs.jid !== dst.community
    )
        return 'scope-unverified' as const;
    const own = [sock.user?.id, sock.user?.lid].filter((x): x is string => !!x).map(norm);
    const me = members(p, own);
    if (me.length !== 1 || !isAdmin(me[0])) return 'permission-unverified' as const;
    const phones = (a: Record<string, string>) =>
        aliases(a).filter((x) => /^\d{1,15}@s\.whatsapp\.net$/.test(x));
    const match = getBinaryNodeChildren(p, 'participant')
        .map((x) => x.attrs)
        .filter((a) => phones(a).some((x) => ledger.token(x) === e.token));
    if (!match.length) return 'no-verified-match' as const;
    if (match.length !== 1) return 'identity-ambiguous' as const;
    const a = match[0],
        ids = aliases(a);
    if (
        !a.jid ||
        !account.test(a.jid) ||
        phones(a).some((x) => ledger.token(x) !== e.token) ||
        members(p, ids).length !== 1
    )
        return 'identity-ambiguous' as const;
    const inChat = members(g, ids);
    if (inChat.length > 1 || inChat.some((c) => phones(c).some((x) => ledger.token(x) !== e.token)))
        return 'identity-ambiguous' as const;
    const owners = [p.attrs.creator, p.attrs.creator_pn, g.attrs.creator, g.attrs.creator_pn]
        .filter(Boolean)
        .map(norm);
    if (
        a.type ||
        inChat.some((c) => c.type) ||
        [...ids, ...inChat.flatMap(aliases)].some(
            (x) => own.includes(x) || owners.includes(x) || dst.exempt.includes(x),
        )
    )
        return 'protected-member' as const;
    return { jid: a.jid, joined: a.join_time, ids };
}

export function relay(
    sock: ModerationSocket,
    all: Society[],
    ledger: Ledger,
    connected = () => true,
) {
    return async (e: ListedCase) => {
        const source = e.source;
        if (!all.some((s) => s.name === source && s.localModeration)) return;
        const destinations = all.filter((s) =>
            s.name === source ? e.reason === 'committee-confirmed' : s.acceptFrom.includes(source),
        );
        for (const dst of destinations) {
            if (!connected() || !ledger.current(source, e.id)) break;
            if (!ledger.claim(source, e.id, dst.name)) continue;
            const record = (outcome: string) => ledger.finish(source, e.id, dst.name, outcome);
            let attempted = false;
            try {
                const first = await inspect(sock, dst, e, ledger);
                if (typeof first === 'string') {
                    record(first);
                    continue;
                }
                if (dst.policy === 'review') {
                    record('review-requested');
                    continue;
                }
                const live = await inspect(sock, dst, e, ledger);
                if (typeof live === 'string') {
                    record(live);
                    continue;
                }
                if (!connected()) {
                    record('check-unavailable');
                    continue;
                }
                if (
                    live.jid !== first.jid ||
                    live.joined !== first.joined ||
                    !ledger.current(source, e.id)
                ) {
                    record('cancelled');
                    continue;
                }
                record('removal-unconfirmed');
                attempted = true;
                const result = await sock.communityParticipantsUpdate(
                    dst.community,
                    [live.jid],
                    'remove',
                );
                if (
                    result.some(
                        (r) => r.status === '200' && r.jid && live.ids.includes(norm(r.jid)),
                    )
                )
                    record('removed');
            } catch {
                record(attempted ? 'removal-unconfirmed' : 'check-unavailable');
            }
        }
    };
}
