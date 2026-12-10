import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { it, beforeEach, afterEach, vi, expect } from 'vitest';
import worker, { monitor, type Env } from '../apps/worker';
import { sign, canonical, day } from '../apps/shared';
let db: DatabaseSync, env: Env;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const ip = '192.0.2.1';
const valid = () => ({
    hostname: host,
    success: true,
    action: 'join',
    cdata: crypto.randomUUID(),
    challenge_ts: new Date().toISOString(),
});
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
    db.exec(readFileSync('apps/worker/migrations/0002_mail.sql', 'utf8'));
    db.exec(readFileSync('apps/worker/migrations/0004_admission.sql', 'utf8'));
    env = {
        DB: {
            prepare,
            batch: (items: any[]) => Promise.all(items.map((i) => i.run())),
        } as unknown as D1Database,
        HOST: host,
        SERVICE_KEY: 's'.repeat(40),
        ADMIN_KEY: 'a'.repeat(40),
        TURNSTILE_SECRET: 'test',
        SESSION_LIMIT: { limit: async () => ({ success: true }) } as RateLimit,
        LIMIT: { limit: async () => ({ success: true }) } as RateLimit,
    };
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(valid())),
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
            headers: { origin, 'cf-connecting-ip': ip },
            body: new URLSearchParams({ 'cf-turnstile-response': 'test' }),
        }),
    );
}
it('does not reveal invites without a valid Turnstile result', async () => {
    await send(await signed(active()));
    expect((await join('https://attacker.example')).status).toBe(403);
    for (const bad of [
        { success: false },
        { ...valid(), action: 'other' },
        { ...valid(), cdata: undefined },
        { ...valid(), cdata: 'bad' },
        { ...valid(), challenge_ts: 'invalid' },
        { ...valid(), challenge_ts: new Date(Date.now() - 121000).toISOString() },
        { ...valid(), challenge_ts: new Date(Date.now() + 60000).toISOString() },
        { ...valid(), hostname: 'bad.example' },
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
            headers: { origin, 'cf-connecting-ip': ip, accept: 'application/json' },
            body: new URLSearchParams({ 'cf-turnstile-response': 'test', ref }),
        });
    expect((await send(request('instagram', 'https://attacker.example'))).status).toBe(403);
    const res = await send(request('instagram'));
    expect(res.headers.get('access-control-allow-origin')).toBe('https://' + host);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ url: 'https://chat.whatsapp.com/' + invite });
    await send(request('linktree'));
    await send(request('inbox'));
    await send(request('welcome_email'));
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
        'redirect:inbox': 1,
        'redirect:welcome_email': 1,
        redirect: 5,
        'rejected:instagram': 1,
        rejected: 1,
    });
});

it('allows 300 students behind one gateway while throttling one repeated session', async () => {
    await send(await signed(active()));
    const config = readFileSync('apps/worker/wrangler.jsonc', 'utf8');
    function limiter(name: string) {
        const counts = new Map<string, number>();
        const row = config.split('\n').find((line) => line.includes('"name": "' + name + '"'))!;
        const max = Number(row.match(/"limit": (\d+)/)![1]);
        return {
            limit: async ({ key }: { key: string }) => {
                const n = (counts.get(key) || 0) + 1;
                counts.set(key, n);
                return { success: n <= max };
            },
        } as RateLimit;
    }
    env.LIMIT = limiter('LIMIT');
    env.SESSION_LIMIT = limiter('SESSION_LIMIT');
    const repeated = valid();
    for (let i = 0; i < 6; i++) {
        vi.mocked(fetch).mockResolvedValueOnce(Response.json(repeated));
        expect((await join()).headers.get('location')).toContain(
            i < 5 ? 'chat.whatsapp.com' : 'error=busy',
        );
    }
    const responses = await Promise.all(Array.from({ length: 300 }, () => join()));
    expect(
        responses.every((r) => r.headers.get('location') === 'https://chat.whatsapp.com/' + invite),
    ).toBe(true);
    for (const [, options] of vi.mocked(fetch).mock.calls)
        expect((options?.body as URLSearchParams).get('remoteip')).toBe(ip);
    expect(db.prepare("select count from metrics where event='limited'").get()?.count).toBe(1);
});

async function mail(path: string, body: Record<string, string>, origin = 'https://' + host) {
    return send(
        new Request('https://worker.test/' + path, {
            method: 'POST',
            headers: { origin, 'cf-connecting-ip': ip },
            body: new URLSearchParams(body),
        }),
    );
}
async function setupMail() {
    await send(await signed(active()));
    env.MAIL_HMAC = 'b'.repeat(64);
    env.MAIL_KEY = 'x'.repeat(64);
    env.MAIL_URL = 'https://script.google.com/macros/s/test/exec';
    vi.mocked(fetch).mockImplementation(async () => new Response('sent'));
}
it('switches policy on existing tabs, waits for both authenticated reset receipts, and invalidates old email tokens',async()=>{
    await setupMail();
    const mode=async()=> (await send(new Request('https://worker.test/mode'))).json();
    expect(await mode()).toEqual({emailOnly:false});
    const change=(value:string)=>db.prepare('UPDATE admission_control SET mode=? WHERE id=1').run(value);
    const token='3'.repeat(64);
    db.prepare('INSERT INTO mail_links(digest,recipient,gateway,issued) VALUES(?,?,?,?)').run(await sign(env.MAIL_KEY!,'token:'+token),'a','b',Date.now()-1000);
    change('lockdown');change('lockdown');
    expect(await mode()).toEqual({emailOnly:true});
    expect((await mail('redeem',{token})).status).toBe(503);
    const ack=async(scope:string,generation:number,key=env.SERVICE_KEY)=>{
        const path='/internal/admission-ack',body=JSON.stringify({scope,generation}),time=String(Date.now()),nonce=crypto.randomUUID();
        return send(new Request('https://worker.test'+path,{method:'POST',body,headers:{'x-time':time,'x-nonce':nonce,'x-signature':await sign(key,canonical('POST',path,time,nonce,body))}}));
    };
    expect((await ack('parent',1,'z'.repeat(32))).status).toBe(401);
    expect((await ack('parent',1)).status).toBe(200);
    expect((await ack('committee',1)).status).toBe(400);
    expect((await ack('general',1)).status).toBe(200);
    expect((await mail('redeem',{token})).status).toBe(410);
    vi.mocked(fetch).mockResolvedValue(Response.json(valid()));
    const direct=await join();expect(direct.headers.get('location')).toContain('email_required');
    change('normal');
    expect((await ack('general',1)).status).toBe(409);
    expect(await mode()).toEqual({emailOnly:true});
    await ack('parent',2);await ack('general',2);expect(await mode()).toEqual({emailOnly:false});
});
it('raises capacity only in lockdown, keeping per-mailbox safeguards and a global ceiling',async()=>{
    await setupMail(); db.exec("UPDATE admission_control SET mode='lockdown'");
    const seed=db.prepare('INSERT INTO mail_links(digest,recipient,gateway,issued) VALUES(?,?,?,?)');
    for(let i=0;i<160;i++)seed.run('d'+i,'r'+i,'g',Date.now()-3600000);
    for(let i=0;i<40;i++)expect((await mail('email',{email:'up'+i+'@port.ac.uk'})).status).toBe(202);
    expect((await mail('email',{email:'another@port.ac.uk'})).status).toBe(429);
    db.exec("DELETE FROM mail_links WHERE digest='d0'");
    expect((await mail('email',{email:'another@port.ac.uk'})).status).toBe(429);
    db.exec("UPDATE mail_links SET issued=issued-360000");
    expect((await mail('email',{email:'another@port.ac.uk'})).status).toBe(202);
    expect((await mail('email',{email:'another@port.ac.uk'})).status).toBe(429);
});
it('sends only to allowed addresses and consumes the link exactly once using the latest invite', async () => {
    await setupMail();
    for (const email of [
        'a@port.ac.uk.evil',
        'a@notport.ac.uk',
        'a@myport.ac.uk,b@port.ac.uk',
        'a+b@port.ac.uk',
        'a@port.ac.uk\nBcc:x@port.ac.uk',
    ])
        expect((await mail('email', { email })).status).toBe(400);
    expect((await mail('email', { email: 'a@port.ac.uk' }, 'https://evil.test')).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    const res = await mail('email', { email: 'Student@MYPORT.ac.uk' });
    expect(res.status).toBe(202);
    const { to, token } = JSON.parse(
        JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).payload,
    );
    expect(to).toBe('student@myport.ac.uk');
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await res.text()).toBe('{}');
    const rows = JSON.stringify(db.prepare('select * from mail_links').all());
    for (const value of [to, token, ip]) expect(rows).not.toContain(value);
    expect((await send(new Request('https://worker.test/redeem'))).status).toBe(404);
    await send(await signed({ ...active(), code: 'B'.repeat(22) }, 100));
    const results = await Promise.all([mail('redeem', { token }), mail('redeem', { token })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    expect(await results.find((r) => r.ok)!.json()).toEqual({
        url: 'https://chat.whatsapp.com/' + 'B'.repeat(22),
    });
});
it('expires links, limits repeated mail and allows another student on the same gateway', async () => {
    await setupMail();
    const email = 's@port.ac.uk';
    expect((await mail('email', { email })).status).toBe(202);
    const { token } = JSON.parse(
        JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).payload,
    );
    expect((await mail('email', { email })).status).toBe(429);
    db.exec('UPDATE mail_links SET issued=issued-901000');
    expect((await mail('redeem', { token })).status).toBe(410);
    for (const status of [202, 429]) {
        expect((await mail('email', { email })).status).toBe(status);
        db.exec('UPDATE mail_links SET issued=issued-61000');
    }
    expect((await mail('email', { email: 'other@myport.ac.uk' })).status).toBe(202);
});
it('rejects a misconfigured mail destination before reserving quota or sending student data', async () => {
    await setupMail();
    for (const endpoint of ['https://example.invalid/mail', 'http://script.google.com/macros/s/test/exec', 'https://script.google.com/macros/s/test/dev']) {
        env.MAIL_URL = endpoint;
        expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(503);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(db.prepare('SELECT COUNT(*) AS n FROM mail_links').get()?.n).toBe(0);
    env.MAIL_URL = 'https://script.google.com/a/macros/example.edu/s/test/exec';
    expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(202);
});
it('never forwards the mail secret on a redirect', async () => {
    await setupMail();
    vi.mocked(fetch).mockResolvedValueOnce(Response.redirect('https://evil.example/', 302));
    expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(503);
    expect(fetch).toHaveBeenCalledOnce();
});

it('reads Google’s one-use receipt with a separate credential-free GET', async () => {
    await setupMail();
    vi.mocked(fetch).mockResolvedValueOnce(
        Response.redirect('https://script.googleusercontent.com/macros/echo', 302),
    );
    expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(202);
    const [url, opts] = vi.mocked(fetch).mock.calls[1];
    expect(url).toBe('https://script.googleusercontent.com/macros/echo');
    expect(opts?.body).toBeUndefined();
    expect(opts?.redirect).toBe('manual');
});
it('pauses new mail after a burst without blocking redemption or normal joins', async () => {
    await setupMail();
    const burst = await Promise.all(
        Array.from({ length: 24 }, (_, i) =>
            mail('email', { email: 'student' + i + '@myport.ac.uk' }),
        ),
    );
    expect(burst.filter((r) => r.status === 202)).toHaveLength(10);
    expect(burst.filter((r) => r.status === 429)).toHaveLength(14);
    expect(fetch).toHaveBeenCalledTimes(10);
    const { token } = JSON.parse(
        JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).payload,
    );
    env.LIMIT.limit = async ({ key }) => ({ success: key !== 'mail:' + ip });
    expect((await mail('redeem', { token })).status).toBe(200);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(valid()));
    expect((await join()).headers.get('location')).toBe('https://chat.whatsapp.com/' + invite);
    env.LIMIT.limit = async () => ({ success: true });
    db.exec('UPDATE mail_links SET issued=issued-840000');
    expect((await mail('email', { email: 'new@port.ac.uk' })).status).toBe(429);
    db.exec('UPDATE mail_links SET issued=issued-61000');
    expect((await mail('email', { email: 'new@port.ac.uk' })).status).toBe(202);
});
it('counts a burst across networks, but allows slower traffic from a shared gateway', async () => {
    await setupMail();
    const seed = db.prepare('INSERT INTO mail_links VALUES(?,?,?,?,0)');
    const now = Date.now();
    for (let i = 0; i < 10; i++) seed.run('t' + i, 'r' + i, 'ip' + i, now - 9000 * i);
    expect((await mail('email', { email: 'new@port.ac.uk' })).status).toBe(429);
    db.exec("UPDATE mail_links SET issued=issued-rowid*60000,gateway='shared'");
    expect((await mail('email', { email: 'new@port.ac.uk' })).status).toBe(202);
});
it('reserves the last daily slot once and reopens as requests age out', async () => {
    await setupMail();
    const seed = db.prepare('INSERT INTO mail_links VALUES(?,?,?,?,0)');
    const now = Date.now();
    for (let i = 1; i <= 49; i++) seed.run('t' + i, 'r' + i, 'shared', now - i * 1200000);
    const responses = await Promise.all(
        ['a', 'b'].map((n) => mail('email', { email: n + '@port.ac.uk' })),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([202, 429]);
    expect(fetch).toHaveBeenCalledOnce();
    db.prepare('UPDATE mail_links SET issued=? WHERE digest=?').run(now - day - 1, 't49');
    expect((await mail('email', { email: 'c@port.ac.uk' })).status).toBe(202);
});
it('honours the rolling hourly limit even for failed sends and mixed case', async () => {
    await setupMail();
    vi.mocked(fetch).mockResolvedValueOnce(new Response('failed'));
    expect((await mail('email', { email: 'S@PORT.AC.UK' })).status).toBe(503);
    db.exec('UPDATE mail_links SET issued=issued-61000');
    expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(202);
    db.exec('UPDATE mail_links SET issued=issued-61000');
    expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(429);
    db.exec('UPDATE mail_links SET issued=issued-3490000');
    expect((await mail('email', { email: 's@port.ac.uk' })).status).toBe(202);
});
