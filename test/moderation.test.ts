import { it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { type WASocket, type WAMessage, type BinaryNode } from 'baileys';
import { type Print, fingerprint, parseCampaigns } from '../apps/rotator/campaigns';
import { moderator, registered, type ConfirmedIncident } from '../apps/rotator/moderation';
const parent = '123@g.us',
    general = '456@g.us',
    sender = '111@lid',
    me = '222@lid';
const path = 'chat.whatsapp.com/' + 'ExampleInvite123456789';
const url = 'https://' + path;
const hashes = new Set([createHash('sha256').update(path).digest('hex')]);
const now = Math.floor(Date.now() / 1000);
function fixture(age = 3600, seeds: Print[] = [], confirmed?: (e:ConfirmedIncident)=>Promise<void>,partner=false) {
    const node = (
        tag: string,
        attrs: Record<string, string> = {},
        content: BinaryNode[] = [],
    ): BinaryNode => ({ tag, attrs, content });
    const user = node('participant', { jid: sender, phone_number: '333@s.whatsapp.net' });
    const profile = node('participant', { jid: sender, join_time: String(now - age) });
    const bot = node('participant', { jid: me, type: 'admin' });
    const chat = node('group', { id: '456' }, [node('linked_parent', { jid: parent }), user, bot]);
    const community = node('group', { id: parent }, [node('parent'), profile, bot]);
    const review = {
        record: vi.fn(async () => true),
        update: vi.fn(async () => {}),
    };
    const remove = vi.fn(async () => [{ status: '200', jid: sender }]);
    const query = vi.fn(async (request: BinaryNode) =>
        node('iq', {}, [request.attrs.to === general ? chat : community]),
    );
    const sendMessage = vi.fn().mockResolvedValue({ key: { id: 'req' } });
    const handle = moderator(
        {
            user: { id: me },
            query,
            sendMessage,
            communityParticipantsUpdate: remove,
        } as unknown as WASocket,
        parent,
        general,
        review,
        hashes,
        now - 60,
        seeds,
        confirmed,partner,
    );
    const message: WAMessage = {
        key: { id: 'message1', remoteJid: general, participant: sender, fromMe: false },
        message: { conversation: 'Hello ' + url },
        messageTimestamp: now,
    };
    const run = () => handle({ messages: [message], type: 'notify' });
    return { review, remove, run, handle, message, chat, profile, user, bot, sendMessage, query };
}
it('checks only exact destinations and preserves the case of invite codes', () => {
    expect(registered('See (' + url + '?mode=gi_t).', hashes)).toBe(true);
    expect(registered(path + '!', hashes)).toBe(true);
    for (const text of [
        url + 'More',
        url + '/other',
        url.toLowerCase(),
        'https://example.com/' + path,
        'https://not' + path,
        'assignment help',
        'https://wa.me/1234',
    ])
        expect(registered(text, hashes)).toBe(false);
});
it('lists only obvious spam after the source removal and receipt; partner ignores commentary',async()=>{
    const notify=vi.fn(async()=>{});
    const f=fixture(3600,[],notify);
    f.message.message={conversation:url}; f.profile.attrs.phone_number='333@s.whatsapp.net'; await f.run();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({phone:'333@s.whatsapp.net',reason:'registered-link'}));
    expect(f.remove.mock.invocationCallOrder[0]).toBeLessThan(notify.mock.invocationCallOrder[0]);
    const uncertain=fixture(3600,[],notify);
    uncertain.message.message={conversation:url};uncertain.profile.attrs.phone_number='333@s.whatsapp.net';
    uncertain.remove.mockResolvedValueOnce([{status:'403',jid:sender}]);await uncertain.run();expect(notify).toHaveBeenCalledTimes(1);
    const partner=fixture(3600,[],notify,true);partner.message.message={conversation:'Warning! Avoid '+url};
    await partner.run();expect(partner.remove).not.toHaveBeenCalled();
    const unknown=fixture(3600,[],notify);unknown.message.message={conversation:url};
    await unknown.run();expect(notify).toHaveBeenCalledTimes(1);
    const old=fixture(100*86400,[],notify,true);old.profile.attrs.phone_number='333@s.whatsapp.net';
    old.message.message={conversation:url};await old.run();
    expect(old.remove).toHaveBeenCalledOnce();expect(notify).toHaveBeenCalledTimes(2);
});
it('requests only one deletion for the specific key even with repeated notifications', async () => {
    const f = fixture();
    await Promise.all([f.run(), f.run()]);
    expect(f.sendMessage).toHaveBeenNthCalledWith(1, general, { delete: f.message.key });
    expect(f.remove).toHaveBeenCalledExactlyOnceWith(parent, [sender], 'remove');
    expect(f.review.record).toHaveBeenCalledWith(
        expect.objectContaining({ sender: '+333', text: 'Hello ' + url }),
    );
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.review.update).toHaveBeenCalledWith(
        expect.objectContaining({ deletion: 'Deletion requested', removal: 'Removed' }),
    );
    expect(f.query.mock.calls.every(([req]) => [general, parent].includes(req.attrs.to))).toBe(
        true,
    );
});
it('recognises own captions and phone number aliases', async () => {
    const f = fixture();
    f.message.message = { imageMessage: { caption: url } };
    f.message.key.participant = '333@s.whatsapp.net';
    f.message.key.participantAlt = sender;
    f.profile.attrs.join_time = String((now - 60) * 1000);
    await f.run();
    expect(f.sendMessage).toHaveBeenCalledOnce();
});
it.each([14 * 86400, 14 * 86400 + 1, -300, NaN])(
    'skips old or unknown Community joins (%s)',
    async (age) => {
        const f = fixture(age);
        f.user.attrs.join_time = String(now - 10);
        await f.run();
        expect(f.sendMessage).not.toHaveBeenCalled();
    },
);
it('skips quoted content, ordinary messages, history, self and other groups before any network lookup', async () => {
    const f = fixture();
    const m = f.message;
    await f.handle({ type: 'append', messages: [m] });
    await f.handle({ type: 'notify', requestId: 'history', messages: [m] });
    await f.handle({
        type: 'notify',
        messages: [
            { ...m, messageTimestamp: now - 600 },
            { ...m, key: { ...m.key, remoteJid: '999@g.us' } },
            { ...m, key: { ...m.key, fromMe: true } },
            { ...m, message: { conversation: 'Can someone help with coursework?' } },
            {
                ...m,
                message: {
                    extendedTextMessage: {
                        text: 'Is this spam?',
                        contextInfo: { quotedMessage: { conversation: url } },
                    },
                },
            },
        ],
    });
    expect(f.query).not.toHaveBeenCalled();
    expect(f.sendMessage).not.toHaveBeenCalled();
});
it('leaves messages alone without verified roles, identity, membership or parent', async () => {
    for (const field of ['user', 'profile', 'bot', 'missing', 'other', 'unknown', 'failure']) {
        const f = fixture();
        if (field === 'user' || field === 'profile') f[field].attrs.type = 'admin';
        if (field === 'bot') delete f.bot.attrs.type;
        if (field === 'missing') delete f.profile.attrs.join_time;
        if (field === 'other') (f.chat.content as BinaryNode[])[0].attrs.jid = '000@g.us';
        if (field === 'unknown') f.message.key.participant = '444@lid';
        if (field === 'failure') f.query.mockRejectedValueOnce(Error('mock'));
        await f.run();
        expect(f.sendMessage).not.toHaveBeenCalled();
    }
});

it('does not use an unrelated alternate identity to establish recent membership', async () => {
    const f = fixture();
    f.message.key.participantAlt = '777@lid';
    f.profile.attrs.jid = '777@lid';
    await f.run();
    expect(f.sendMessage).not.toHaveBeenCalled();
});

it('takes no action without a private receipt', async () => {
    const f = fixture();
    f.review.record.mockRejectedValueOnce(Error());
    await f.run();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
});

it('ignores messages predating activation and duplicate log receipts', async () => {
    const f = fixture();
    f.message.messageTimestamp = now - 90;
    await f.run();
    expect(f.query).not.toHaveBeenCalled();
    f.message.messageTimestamp = now;
    f.review.record.mockResolvedValueOnce(false);
    await f.run();
    expect(f.review.record).toHaveBeenCalledOnce();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
});
it('skips enforcement after promotion while saving evidence', async () => {
    const f = fixture();
    f.review.record.mockImplementationOnce(async () => {
        f.profile.attrs.type = 'admin';
        return true;
    });
    await f.run();
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.review.update).toHaveBeenCalledWith(expect.objectContaining({ removal: 'Skipped' }));
});
it('never sends alerts when the spreadsheet outcome write fails', async () => {
    const f = fixture();
    f.review.update.mockRejectedValueOnce(Error());
    await f.run();
    expect(f.sendMessage).toHaveBeenCalledExactlyOnceWith(general, { delete: f.message.key });
});
it('does not remove when the deletion request fails', async () => {
    const f = fixture();
    f.sendMessage.mockRejectedValueOnce(Error());
    await f.run();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.sendMessage).toHaveBeenCalledOnce();
    expect(f.review.update).toHaveBeenCalledWith(expect.objectContaining({ removal: 'Skipped' }));
});
it('runs initial lookups together and sends deletion before removal checks', async () => {
    const f = fixture();
    const run = f.run();
    expect(f.query).toHaveBeenCalledTimes(2);
    await run;
    expect(f.review.record.mock.invocationCallOrder[0]).toBeLessThan(
        f.sendMessage.mock.invocationCallOrder[0],
    );
    expect(f.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(
        f.query.mock.invocationCallOrder[2],
    );
    expect(f.query.mock.invocationCallOrder[3]).toBeLessThan(f.remove.mock.invocationCallOrder[0]);
});
it('protects a newly promoted admin during the post-deletion recheck', async () => {
    const f = fixture();
    f.sendMessage.mockImplementationOnce(async () => {
        f.profile.attrs.type = 'admin';
        return { key: { id: 'del' } };
    });
    await f.run();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.review.update).toHaveBeenCalledWith(
        expect.objectContaining({ deletion: 'Deletion requested', removal: 'Skipped' }),
    );
});
const pitch =
    'Our fictional sample campaign provides very specific writing services for students across many subjects including mathematics history science literature research and programming every single weekend. Contact our sample team today for a custom project.';
const sample = [fingerprint(pitch)!];
it('enforces exact registered text with a changed destination on day eleven', async () => {
    const f = fixture(11 * 86400, sample);
    f.message.message = {
        conversation:
            '**' +
            pitch.toUpperCase().replace('WRITING', 'WRI\u200bTING') +
            '** +44 7700 900123 https://example.org/changed',
    };
    await f.run();
    expect(f.sendMessage).toHaveBeenCalledExactlyOnceWith(general, { delete: f.message.key });
    expect(f.remove).toHaveBeenCalledExactlyOnceWith(parent, [sender], 'remove');
    expect(f.review.record).toHaveBeenCalledWith(
        expect.objectContaining({ age: 15840, url: 'Exact message fingerprint' }),
    );
});
it('restricts similar text to spreadsheet review', async () => {
    const f = fixture(11 * 86400, sample);
    f.message.message = { conversation: 'Updated ' + pitch + ' https://example.org/new' };
    await f.run();
    expect(f.review.update).toHaveBeenCalledWith(
        expect.objectContaining({ deletion: 'Review only', removal: 'Skipped' }),
    );
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
});
it('never acts on ordinary links, short text or quoted campaign text', async () => {
    const f = fixture(11 * 86400, sample);
    for (const conversation of [
        'https://example.org/new',
        'Can anyone help with writing? ' + url.replace('Example', 'Student'),
        'We are meeting at the library for our next project, please join us for the weekly coding session https://example.org/new',
    ]) {
        f.message.message = { conversation };
        await f.run();
    }
    f.message.message = {
        extendedTextMessage: {
            text: 'Beware',
            contextInfo: { quotedMessage: { conversation: pitch } },
        },
    };
    await f.run();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.review.record).not.toHaveBeenCalled();
});
it('exempts admins and members at or past day fourteen from text rules', async () => {
    for (const age of [11 * 86400, 14 * 86400, 15 * 86400]) {
        const f = fixture(age, sample);
        if (age === 11 * 86400) f.profile.attrs.type = 'admin';
        f.message.message = { conversation: pitch };
        await f.run();
        expect(f.review.record).not.toHaveBeenCalled();
        expect(f.remove).not.toHaveBeenCalled();
    }
});
it('still enforces registered destinations just inside the 14 day boundary', async () => {
    const f = fixture(14 * 86400 - 40);
    await f.run();
    expect(f.remove).toHaveBeenCalledOnce();
});

it('validates private campaign files', () => {
    expect(parseCampaigns(JSON.stringify(sample))).toEqual(sample);
    expect(() => parseCampaigns('[]')).toThrow();
    expect(() => parseCampaigns('[{}]')).toThrow();
});
