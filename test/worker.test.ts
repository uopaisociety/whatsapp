import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { it, beforeEach, afterEach, vi, expect } from 'vitest';
import worker, { monitor, type Env } from '../apps/worker';
import { sign, canonical, day } from '../apps/shared';
let db: DatabaseSync, env: Env;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const host = 'uopaisociety.github.io';
const invite = 'A'.repeat(22);
function prepare(sql: string) {
    const stmt = db.prepare(sql);
    let values: any[] = [];
    return {
        bind(...args: any[]) {
            values = args;
            return this;
        },
        async first() {
            return stmt.get(...values);
        },
        async all() {
            return { results: stmt.all(...values) };
        },
        async run() {
            return { meta: stmt.run(...values) };
        },
    };
}
beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(readFileSync('apps/worker/migrations/0001.sql', 'utf8'));
    env = {
        DB: {
            prepare,
            batch: (items: any[]) => Promise.all(items.map((i) => i.run())),
        } as unknown as D1Database,
        HOST: host,
        SERVICE_KEY: 's'.repeat(40),
        ADMIN_KEY: 'a'.repeat(40),
        TURNSTILE_SECRET: 'test',
        LIMIT: { limit: async () => ({ success: true }) } as RateLimit,
    };
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ hostname: host, success: true, action: 'join' })),
    );
});
afterEach(() => {
    db.close();
    vi.unstubAllGlobals();
});
async function signed(data: unknown, offset = 0, key = env.SERVICE_KEY) {
    const method = data ? 'PUT' : 'GET',
        path = data ? '/internal/invite' : '/internal/stats',
        body = data ? JSON.stringify(data) : '';
    const time = String(Date.now() + offset),
        nonce = crypto.randomUUID();
    return new Request('https://worker.test' + path, {
        method,
        body: body || undefined,
        headers: {
            'x-time': time,
            'x-nonce': nonce,
            'x-signature': await sign(key, canonical(method, path, time, nonce, body)),
        },
    });
}
const active = () => ({ status: 'active', code: invite, changed: Date.now() });
const send = (r: Request) => worker.fetch(r, env, ctx);
function join(origin = 'https://' + host) {
    return send(
        new Request('https://worker.test/join', {
            method: 'POST',
            headers: { origin },
            body: new URLSearchParams({ 'cf-turnstile-response': 'test' }),
        }),
    );
}
it('does not reveal invites without a valid Turnstile result', async () => {
    await send(await signed(active()));
    expect((await join('https://attacker.example')).status).toBe(403);
    for (const bad of [
        { success: false },
        { success: true, hostname: host, action: 'other' },
        { success: true, hostname: 'bad.example', action: 'join' },
    ]) {
        vi.mocked(fetch).mockResolvedValueOnce(Response.json(bad));
        expect((await join()).headers.get('location')).toContain('?error=verify');
    }
});
it('redirects only to WhatsApp, prevents caching and disables joins during rotation', async () => {
    expect((await join()).headers.get('location')).toContain('offline');
    expect((await send(await signed(active()))).status).toBe(200);
    const r = await join();
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('https://chat.whatsapp.com/' + invite);
    expect(r.headers.get('cache-control')).toBe('no-store');
    await send(await signed({ status: 'rotating' }, 100));
    expect((await join()).headers.get('location')).toContain('offline');
});
it('rejects replay, bad signatures, stale updates and non-code URLs', async () => {
    const req = await signed(active());
    expect((await send(req.clone() as Request)).status).toBe(200);
    expect((await send(req)).status).toBe(409);
    expect((await send(await signed(active(), -1000))).status).toBe(409);
    expect((await send(await signed(active(), -100000))).status).toBe(401);
    expect((await send(await signed(active(), 0, env.ADMIN_KEY))).status).toBe(401);
    expect((await send(await signed({ ...active(), code: 'https://host.example' }))).status).toBe(
        400,
    );
});
it('limits repeated requests before checking tokens', async () => {
    env.LIMIT.limit = async () => ({ success: false });
    expect((await join()).headers.get('location')).toContain('busy');
    expect(fetch).not.toHaveBeenCalled();
});
it('withholds expired invites and redacts admin statistics', async () => {
    await send(await signed({ ...active(), changed: Date.now() - 2 * day }));
    expect((await join()).headers.get('location')).toContain('offline');
    expect((await send(await signed(null))).status).toBe(401);
    const r = await send(await signed(null, 0, env.ADMIN_KEY));
    expect(r.status).toBe(200);
    expect(await r.text()).not.toContain(invite);
});
it('deduplicates alarms and reports recovery', async () => {
    env.DISCORD_WEBHOOK = 'https://example.invalid';
    await monitor(env);
    await monitor(env);
    expect(fetch).toHaveBeenCalledOnce();
    await send(await signed(active()));
    db.prepare('UPDATE current_invite SET heartbeat=?').run(Date.now());
    await monitor(env);
    expect(fetch).toHaveBeenCalledTimes(2);
});
it('returns a protected URL only to the website and attributes successful referrals', async () => {
    await send(await signed(active()));
    const request = (ref: string, origin = 'https://' + host) =>
        new Request('https://worker.test/join', {
            method: 'POST',
            headers: { origin, accept: 'application/json' },
            body: new URLSearchParams({ 'cf-turnstile-response': 'test', ref }),
        });
    expect((await send(request('instagram', 'https://attacker.example'))).status).toBe(403);
    const res = await send(request('instagram'));
    expect(res.headers.get('access-control-allow-origin')).toBe('https://' + host);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ url: 'https://chat.whatsapp.com/' + invite });
    await send(request('linktree'));
    await send(request('private-input'));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: false }));
    const blocked = await send(request('instagram'));
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: 'verify' });
    const rows = db.prepare('select event,count from metrics').all();
    const totals = Object.fromEntries(rows.map((row) => [row.event, row.count]));
    expect(totals).toEqual({
        'redirect:instagram': 1,
        'redirect:linktree': 1,
        'redirect:direct': 1,
        redirect: 3,
        'rejected:instagram': 1,
        rejected: 1,
    });
});
