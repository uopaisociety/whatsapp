import { it, expect, vi } from 'vitest';
import { createHmac, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { signedPost } from '../apps/shared';
it('accepts a signed request once and rejects forged, stale, mismatched or legacy requests', async () => {
    const key = 'b'.repeat(64),
        pin = createHash('sha256').update(key).digest('hex');
    const props: Record<string, string> = {};
    const db = {
        getProperties: () => ({ ...props }),
        getProperty: (k: string) => props[k],
        setProperty: (k: string, v: string) => (props[k] = v),
        deleteProperty: (k: string) => delete props[k],
    };
    const sendEmail = vi.fn(),
        lock = { waitLock: vi.fn(), releaseLock: vi.fn() };
    const handler = runInNewContext(
        readFileSync('apps/mail/Code.gs', 'utf8').replace('REPLACE_WITH_SHA256_HEX', pin) +
            '\ndoPost',
        {
            ContentService: { createTextOutput: (x: string) => x },
            Utilities: {
                Charset: {},
                DigestAlgorithm: {},
                computeDigest: (_: unknown, x: string) => [
                    ...createHash('sha256').update(x).digest(),
                ],
                computeHmacSha256Signature: (m: string, k: string) => [
                    ...createHmac('sha256', k).update(m).digest(),
                ],
            },
            PropertiesService: { getScriptProperties: () => db },
            LockService: { getScriptLock: () => lock },
            MailApp: { sendEmail },
            Date: { now: () => Date.now() },
        },
    );
    const post = (contents: string) => handler({ postData: { contents, length: contents.length } });
    const data = { to: 'test@port.ac.uk', token: 'a'.repeat(64) };
    expect(post(JSON.stringify({ provision: 'a'.repeat(64) }))).toBe('denied');
    expect(post(JSON.stringify({ provision: key }))).toBe('ready');
    expect(post(JSON.stringify({ provision: key }))).toBe('denied');
    expect(post(JSON.stringify({ key, ...data }))).toBe('denied');
    expect(post(await signedPost(key, 'moderation', data))).toBe('denied');
    const body = await signedPost(key, 'mail', data);
    expect(body).not.toContain(key);
    expect(post(body.replace('test@', 'edited@'))).toBe('denied');
    expect(post(body)).toBe('sent');
    expect(post(body)).toBe('denied');
    vi.useFakeTimers();
    try {
        const t = Date.now();
        const stale = await signedPost(key, 'mail', data);
        vi.setSystemTime(t + 61000);
        expect(post(stale)).toBe('denied');
    } finally {
        vi.useRealTimers();
    }
    expect(sendEmail).toHaveBeenCalledOnce();
});
