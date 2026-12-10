import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BinaryNode } from 'baileys';
import { openLedger, retention } from '../apps/rotator/society-ledger';
import { roster, relay } from '../apps/rotator/societies';
import type { ModerationSocket } from '../apps/rotator/moderation';
import { prepareNetwork } from '../apps/rotator/society-network';
import { fingerprint } from '../apps/rotator/campaigns';
const now = 1900000000,
    phone = '11111111@s.whatsapp.net',
    incident = 'abcdefabcdef1234';
const home = {
    name: 'ai-society',
    community: '11@g.us',
    general: '12@g.us',
    localModeration: true,
    policy: 'remove',
};
const partner = {
    name: 'research',
    community: '21@g.us',
    general: '22@g.us',
    localModeration: true,
    policy: 'remove',
    acceptFrom: ['ai-society'],
};
const config = (rows: unknown[]) =>
    roster(JSON.stringify({ version: 1, societies: rows }), home.community, home.general);
function fixture(mode = 'remove') {
    const ledger = openLedger(':memory:', () => now);
    const all = config([home, { ...partner, policy: mode }]);
    const node = (
        tag: string,
        attrs: Record<string, string> = {},
        content: BinaryNode[] = [],
    ): BinaryNode => ({ tag, attrs, content });
    const member = node('participant', {
        jid: '101@lid',
        phone_number: phone,
        join_time: String(now - 100 * 86400),
    });
    const bot = node('participant', { jid: '987@lid', type: 'admin' });
    const parent = node('group', { id: '21' }, [node('parent'), member, bot]);
    const general = node('group', { id: '22' }, [
        node('linked_parent', { jid: partner.community }),
        member,
        bot,
    ]);
    const query = vi.fn(async (q: BinaryNode) =>
        node('iq', {}, [q.attrs.to === partner.community ? parent : general]),
    );
    const remove = vi.fn(async () => [{ jid: member.attrs.jid, status: '200' }]);
    const sock = {
        user: { id: '987@lid' },
        query,
        communityParticipantsUpdate: remove,
    } as unknown as ModerationSocket;
    ledger.register(home.name, incident, phone, now, 'exact-campaign');
    const run = () => relay(sock, all, ledger)(ledger.active()[0]);
    const report = () => ledger.report(partner.name)[0]?.outcome;
    return { all, ledger, sock, query, remove, member, parent, general, bot, run, report, node };
}
describe('shared confirmed-spam list', () => {
    it('starts example partners in one-way review without local moderation', () => {
        const rows = roster(readFileSync('ops/societies.example.json', 'utf8'), '101@g.us', '102@g.us');
        expect(rows.find(r => r.name === 'ai-society')?.acceptFrom).toEqual([]);
        expect(rows.find(r => r.name === 'example-partner')).toMatchObject({
            localModeration: false, acceptFrom: ['ai-society'], policy: 'review',
        });
    });
    it('routes an exact shared campaign from a partner through local deletion and both community removals, without sharing the message', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'society-end-to-end-'));
        const text =
            'Synthetic example of a confirmed recurring campaign for private offline moderation testing with many distinct words.';
        const rules = config([{ ...home, acceptFrom: ['research'] }, partner]);
        const record = vi.fn(async () => true),
            review = {
                record,
                update: async () => {},
                approved: new Set([fingerprint(text)!.digest]),
            };
        const runtime = prepareNetwork(rules, dir, [], review);
        const node = (
            tag: string,
            attrs: Record<string, string> = {},
            content: BinaryNode[] = [],
        ): BinaryNode => ({ tag, attrs, content });
        const time = Math.floor(Date.now() / 1000),
            speaker = node('participant', {
                jid: '321@lid',
                phone_number: phone,
                join_time: String(time - 100 * 86400),
            }),
            admin = node('participant', { jid: '987@lid', type: 'admin' });
        const query = vi.fn(async (q: BinaryNode) => {
            const s = rules.find((r) => r.general === q.attrs.to || r.community === q.attrs.to)!;
            return node('iq', {}, [
                node('group', { id: q.attrs.to.split('@')[0] }, [
                    q.attrs.to === s.community
                        ? node('parent')
                        : node('linked_parent', { jid: s.community }),
                    speaker,
                    admin,
                ]),
            ]);
        });
        const remove = vi.fn(async () => [{ jid: '321@lid', status: '200' }]),
            send = vi.fn(async () => ({ key: { id: 'deleted' } }));
        const session = runtime(
            {
                user: { id: '987@lid' },
                query,
                communityParticipantsUpdate: remove,
                sendMessage: send,
            } as unknown as ModerationSocket,
            () => true,
        );
        try {
            await session.partner({
                type: 'notify',
                messages: [
                    {
                        key: { id: 'msg1', participant: '321@lid', remoteJid: partner.general },
                        messageTimestamp: time,
                        message: { conversation: text },
                    },
                ],
            });
            await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
            expect(remove.mock.calls).toEqual([
                [partner.community, ['321@lid'], 'remove'],
                [home.community, ['321@lid'], 'remove'],
            ]);
            expect(send).toHaveBeenCalledOnce();
            expect(send.mock.calls[0]).toEqual([
                partner.general,
                { delete: { id: 'msg1', participant: '321@lid', remoteJid: partner.general } },
            ]);
            expect(record).not.toHaveBeenCalled();
            const l = openLedger(join(dir, 'society-cases.sqlite'));
            try {
                expect(l.report(home.name)[0]).toMatchObject({ outcome: 'removed' });
                expect(l.origins(partner.name)[0]).toMatchObject({ removal: 'Removed' });
            } finally {
                l.close();
            }
        } finally {
            runtime.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });
    it('rejects duplicate scopes, unexpected config and unknown trust; a home-only roster never scans other chats', async () => {
        expect(() => config([home, { ...partner, general: home.community }])).toThrow();
        expect(() => config([home, { ...partner, acceptFrom: ['unknown'] }])).toThrow();
        expect(() => config([home, { ...partner, wildcard: true }])).toThrow();
        const f = fixture();
        await relay(f.sock, config([home]), f.ledger)(f.ledger.active()[0]);
        await relay(
            f.sock,
            config([home, { ...partner, acceptFrom: [] }]),
            f.ledger,
        )(f.ledger.active()[0]);
        expect(f.query).not.toHaveBeenCalled();
        f.ledger.close();
    });
    it('checks exact account in opted-in communities and removes even after 14 days; duplicate processing is harmless', async () => {
        const f = fixture();
        await Promise.all([f.run(), f.run()]);
        await f.run();
        expect(f.remove).toHaveBeenCalledExactlyOnceWith(partner.community, ['101@lid'], 'remove');
        expect(f.report()).toBe('removed');
        expect(
            f.query.mock.calls.every(([q]) =>
                [partner.community, partner.general].includes(q.attrs.to),
            ),
        ).toBe(true);
        expect(f.ledger.withdraw(home.name, incident)).toBe(true);
        expect(f.ledger.active()).toEqual([]);
        expect(f.ledger.report(partner.name)[0]).toMatchObject({
            outcome: 'removed',
            withdrawn: 1,
        });
        f.ledger.close();
    });
    it.each([
        'protected',
        'ambiguous',
        'missing',
        'untrusted-group',
        'no-admin',
        'review',
        'promotion',
        'recall',
    ])('never removes for %s', async (scenario) => {
        const f = fixture(scenario === 'review' ? 'review' : 'remove');
        if (scenario === 'protected') f.all[1].exempt = [phone];
        if (scenario === 'ambiguous')
            (f.parent.content as BinaryNode[]).push(
                f.node('participant', { jid: '777@lid', phone_number: phone }),
            );
        if (scenario === 'missing') delete f.member.attrs.phone_number;
        if (scenario === 'untrusted-group')
            (f.general.content as BinaryNode[])[0].attrs.jid = '000@g.us';
        if (scenario === 'no-admin') delete f.bot.attrs.type;
        if (scenario === 'promotion' || scenario === 'recall')
            f.query.mockImplementation(async (q) => {
                if (f.query.mock.calls.length >= 3) {
                    if (scenario === 'promotion') f.member.attrs.type = 'admin';
                    else f.ledger.withdraw(home.name, incident);
                }
                return f.node('iq', {}, [q.attrs.to === partner.community ? f.parent : f.general]);
            });
        await f.run();
        expect(f.remove).not.toHaveBeenCalled();
        if (scenario === 'review') expect(f.report()).toBe('review-requested');
        f.ledger.close();
    });
    it('does not replay an ambiguous removal', async () => {
        const f = fixture();
        f.remove.mockRejectedValueOnce(Error('timeout'));
        await f.run();
        await f.run();
        expect(f.remove).toHaveBeenCalledOnce();
        expect(f.report()).toBe('removal-unconfirmed');
        f.ledger.close();
    });
    it('checks the source community too when an operator explicitly adds a confirmed case', async () => {
        const f = fixture();
        const id = '1234123412341234';
        f.ledger.withdraw(home.name, incident);
        f.ledger.register(partner.name, id, phone, now, 'committee-confirmed');
        await relay(f.sock, f.all, f.ledger)(f.ledger.active()[0]);
        expect(f.remove).toHaveBeenCalledExactlyOnceWith(partner.community, ['101@lid'], 'remove');
        f.ledger.close();
    });
    it('persists private, keyed case references, deduplicates active numbers, and expires cases', () => {
        const dir = mkdtempSync(join(tmpdir(), 'society-list-')),
            path = join(dir, 'network.sqlite');
        let t = now;
        try {
            let l = openLedger(path, () => t);
            expect(l.register(home.name, incident, phone, t, 'committee-confirmed')).toBe(true);
            const token = l.token(phone);
            l.close();
            l = openLedger(path, () => t);
            expect(l.token(phone)).toBe(token);
            expect(l.active()).toHaveLength(1);
            expect(l.register(home.name, 'aaaaaaaaaaaaaaaa', phone, t, 'committee-confirmed')).toBe(
                false,
            );
            expect(readFileSync(path).includes(Buffer.from(phone))).toBe(false);
            expect(JSON.stringify(l.report(home.name))).not.toContain(token);
            t += retention + 1;
            l.sweep();
            expect(l.active()).toHaveLength(0);
            l.close();
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
