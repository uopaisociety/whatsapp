import { signedPost, canonical, sign, validUpdate, validCode, day } from '../shared';
export interface Env {
    DB: D1Database;
    LIMIT: RateLimit;
    SESSION_LIMIT: RateLimit;
    HOST: string;
    TURNSTILE_SECRET: string;
    SERVICE_KEY: string;
    MAIL_KEY?: string;
    MAIL_HMAC?: string;
    MAIL_URL?: string;
    ADMIN_KEY: string;
    DISCORD_WEBHOOK?: string;
}
type State = {
    mode: 'normal'|'lockdown';
    generation: number;
    changed_ms: number;
    parent_done: number;
    general_done: number;
    status: string;
    code: string | null;
    changed: number;
    heartbeat: number;
    alert: string;
    version: number;
};
const headers = {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
};
const reply = (status: number, value: unknown = {}) => Response.json(value, { status, headers });
const state = (env: Env) =>
    env.DB.prepare('SELECT i.*,a.mode,a.generation,a.changed_ms,a.parent_done,a.general_done FROM current_invite i JOIN admission_control a ON a.id=i.id WHERE i.id=1').first<State>();
const settled = (s:State) => s.parent_done===1 && s.general_done===1;
const stale = (s: State) =>
    s.status !== 'active' || !validCode(s.code) || Date.now() - s.changed > day + 1800000;
function back(env: Env, reason: string) {
    return new Response(null, {
        status: 303,
        headers: { ...headers, location: 'https://' + env.HOST + '/join/whatsapp/?error=' + reason },
    });
}
async function metric(env: Env, event: string) {
    await env.DB.prepare(
        "INSERT INTO metrics VALUES(date('now'),?,1) ON CONFLICT(day,event) DO UPDATE SET count=count+1",
    )
        .bind(event)
        .run();
}
const sources = new Set([
    'instagram',
    'linktree',
    'inbox',
    'welcome_email',
    'upsu',
    'luma',
    'qr',
    'website',
]);
async function join(r: Request, env: Env, ctx: ExecutionContext) {
    if (r.headers.get('origin') !== 'https://' + env.HOST) return reply(403);
    const json = r.headers.get('accept') === 'application/json';
    const resultHeaders = {
        ...headers,
        'access-control-allow-origin': 'https://' + env.HOST,
        vary: 'Origin, Accept',
    };
    const fail = (error: string, status: number) =>
        json ? Response.json({ error }, { headers: resultHeaders, status }) : back(env, error);

    if (!r.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
        return reply(415);
    const form = new URLSearchParams(await bounded(r));
    const ref = form.get('ref') || '';
    const source = sources.has(ref) ? ref : 'direct';
    const track = (event: string) =>
        ctx.waitUntil(
            Promise.all([metric(env, event), metric(env, event + ':' + source)]).catch(() => {}),
        );
    const token = form.get('cf-turnstile-response');
    if (!token || token.length > 2048 || !env.TURNSTILE_SECRET) return fail('verify', 403);
    const ip = r.headers.get('cf-connecting-ip');
    if (!ip) return fail('offline', 503);
    // Broad flood guard only. Many students may share one campus gateway.
    if (!(await env.LIMIT.limit({ key: ip })).success) return fail('busy', 429);
    const verify = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
        signal: AbortSignal.timeout(8000),
    });
    if (!verify.ok) return fail('offline', 503);
    const result = (await verify.json()) as {
        success: boolean;
        hostname: string;
        action: string;
        cdata?: string;
        challenge_ts?: string;
    };
    const age = Date.now() - Date.parse(result.challenge_ts || '');
    if (
        result.success !== true ||
        result.hostname !== env.HOST ||
        result.action !== 'join' ||
        !Number.isFinite(age) ||
        age < -30000 ||
        age > 120000 ||
        typeof result.cdata !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(result.cdata)
    ) {
        track('rejected');
        return fail('verify', 403);
    }
    // Only use the value returned by Siteverify. It is a resettable throttle key, never proof of identity.
    if (!(await env.SESSION_LIMIT.limit({ key: result.cdata })).success) {
        track('limited');
        return fail('busy', 429);
    }
    const s = await state(env);
    if (s && (s.mode==='lockdown' || !settled(s))) return fail('email_required',403);
    if (!s || stale(s)) {
        track('unavailable');
        return fail('offline', 503);
    }
    track('redirect');
    if (json)
        return Response.json(
            { url: 'https://chat.whatsapp.com/' + s.code },
            { headers: resultHeaders },
        );
    return new Response(null, {
        status: 303,
        headers: { ...headers, location: 'https://chat.whatsapp.com/' + s.code },
    });
}
async function emailFallback(r: Request, env: Env, redeem: boolean) {
    if (r.headers.get('origin') !== 'https://' + env.HOST) return reply(403);
    const result = (status: number, value: object = {}) =>
        Response.json(value, {
            status,
            headers: {
                ...headers,
                'access-control-allow-origin': 'https://' + env.HOST,
                vary: 'Origin',
            },
        });
    const ip = r.headers.get('cf-connecting-ip');
    const key = env.MAIL_KEY;
    if (!ip || !key || !env.MAIL_URL || (!redeem && !mailEndpoint(env.MAIL_URL))) return result(503);
    if (!r.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
        return result(415);
    if (!(await env.LIMIT.limit({ key: (redeem ? 'redeem:' : 'mail:') + ip })).success)
        return result(429);
    const form = new URLSearchParams(await bounded(r));
    const now = Date.now();
    const current = await state(env);
    if (!current || stale(current)) return result(503);
    if (redeem) {
        const token = form.get('token') || '';
        if (!/^[0-9a-f]{64}$/.test(token)) return result(410);
        if (!settled(current)) return result(503);
        const used = await env.DB.prepare(
            'UPDATE mail_links SET used=1 WHERE digest=? AND used=0 AND issued>? AND issued>(SELECT changed_ms FROM admission_control WHERE id=1) AND EXISTS(SELECT 1 FROM admission_control WHERE id=1 AND generation=? AND parent_done=1 AND general_done=1)',
        )
            .bind(await sign(key, 'token:' + token), now - 900000,current.generation)
            .run();
        if (!used.meta.changes) return result(410);
        return result(200, { url: 'https://chat.whatsapp.com/' + current.code });
    }
    const to = (form.get('email') || '').trim().toLowerCase();
    if (
        !/^[a-z0-9][a-z0-9._-]{0,63}@(myport|port)\.ac\.uk$/.test(to) ||
        to.includes('..') ||
        to.includes('.@')
    )
        return result(400);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
        b.toString(16).padStart(2, '0'),
    ).join('');
    if (!env.MAIL_HMAC) return result(503);
    const recipient = await sign(key, 'mail:' + to);
    const gateway = await sign(key, 'gateway:' + ip);
    const digest = await sign(key, 'token:' + token);
    const elevated = current.mode==='lockdown';
    // Reserve before sending. One statement keeps simultaneous requests within budget.
    const reservation = await env.DB.prepare(
        'INSERT INTO mail_links(digest,recipient,gateway,issued) SELECT ?,?,?,? WHERE ' +
            'NOT EXISTS(SELECT 1 FROM mail_links WHERE recipient=? AND issued>?-60000) AND ' +
            '(SELECT count(*) FROM mail_links WHERE recipient=? AND issued>?-3600000)<2 AND ' +
            '(SELECT count(*) FROM mail_links WHERE gateway=? AND issued>?-600000)<100 AND ' +
            '(SELECT count(*) FROM mail_links WHERE issued>?-86400000)<? AND ' +
            // A burst ends at its last accepted request. Rejections cannot extend the pause.
            'NOT EXISTS (SELECT 1 FROM mail_links last WHERE last.issued>? AND ' +
            '(SELECT count(*) FROM mail_links prior WHERE prior.issued BETWEEN last.issued-120000 AND last.issued)>=?)',
    )
        .bind(
            digest,
            recipient,
            gateway,
            now,
            recipient,
            now,
            recipient,
            now,
            gateway,
            now,
            now,
            elevated ? 200 : 50,
            now-(elevated ? 300000 : 900000),
            elevated ? 40 : 10,
        )
        .run();
    if (!reservation.meta.changes) return result(429);
    return (await mailReceipt(
        env.MAIL_URL,
        await signedPost(env.MAIL_HMAC!, 'mail', { to, token }),
    )) === 'sent'
        ? result(202)
        : result(503);
}
function mailEndpoint(endpoint: string) {
    return /^https:\/\/script\.google\.com\/(?:macros\/s|a\/macros\/[a-zA-Z0-9.-]+\/s)\/[\w-]+\/exec$/.test(endpoint);
}
async function mailReceipt(endpoint: string, body: string) {
    if (!mailEndpoint(endpoint)) return 'invalid';
    const sent = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(20000),
        redirect: 'manual',
    });
    // Apps Script ContentService returns a one-use URL. Never forward credentials.
    let receipt = sent;
    if (sent.status === 302 || sent.status === 303) {
        const url = new URL(sent.headers.get('location') || '');
        if (url.origin !== 'https://script.googleusercontent.com' || url.username || url.password) return 'invalid';
        receipt = await fetch(url.toString(), {
            redirect: 'manual',
            signal: AbortSignal.timeout(6000),
        });
    }
    return receipt.ok ? (await bounded(receipt)).trim() : 'failed';
}
async function bounded(r: Request | Response) {
    const reader = r.body?.getReader();
    if (!reader) return '';
    let length = 0,
        body = '';
    const decoder = new TextDecoder();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return body + decoder.decode();
        length += value.length;
        if (length > 8192) {
            await reader.cancel();
            throw Error('oversize');
        }
        body += decoder.decode(value, { stream: true });
    }
}
async function internal(r: Request, env: Env, path: string) {
    const checkMail = path === '/internal/mail-check';
    const stats = path === '/internal/stats' || checkMail;
    const stamp = r.headers.get('x-time') || '',
        nonce = r.headers.get('x-nonce') || '',
        sig = r.headers.get('x-signature') || '';
    if (
        !/^\d{13}$/.test(stamp) ||
        Math.abs(Date.now() - Number(stamp)) > 90000 ||
        !/^[-a-f0-9]{36}$/.test(nonce) ||
        !/^\w{64}$/.test(sig)
    )
        return reply(401);
    const body = await bounded(r);
    const expected = await sign(
        stats ? env.ADMIN_KEY : env.SERVICE_KEY,
        canonical(r.method, path, stamp, nonce, body),
    );
    let diff = 0;
    for (let i = 0; i < 64; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
    if (diff) return reply(401);
    const receipt = await env.DB.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?)')
        .bind(nonce, +stamp)
        .run();
    if (!receipt.meta.changes) return reply(409);
    if (path==='/internal/admission') return reply(200,await env.DB.prepare('SELECT generation,parent_done,general_done FROM admission_control WHERE id=1').first());
    if (path==='/internal/admission-ack') {
        const a=JSON.parse(body||'null');
        if (!a || !Number.isSafeInteger(a.generation) || a.generation<1 || !['parent','general'].includes(a.scope)) return reply(400);
        const column=a.scope==='parent'?'parent_done':'general_done';
        const saved=await env.DB.prepare('UPDATE admission_control SET '+column+'=1 WHERE id=1 AND generation=?').bind(a.generation).run();
        return reply(saved.meta.changes?200:409);
    }
    if (checkMail) {
        const ready =
            !!env.MAIL_URL &&
            !!env.MAIL_HMAC &&
            (await mailReceipt(
                env.MAIL_URL,
                await signedPost(env.MAIL_HMAC, 'mail', { action: 'ping' }),
            )) === 'ready';
        return reply(ready ? 200 : 503, { ready });
    }
    if (stats) {
        const s = await state(env);
        return reply(200, {
            status: s?.status,
            changed: s?.changed,
            heartbeat: s?.heartbeat,
            metrics: (
                await env.DB.prepare(
                    "SELECT * FROM metrics WHERE day>=date('now','-30 days')",
                ).all()
            ).results,
            rotations: (
                await env.DB.prepare('SELECT * FROM rotations ORDER BY version DESC LIMIT 30').all()
            ).results,
        });
    }
    if (path === '/internal/heartbeat') {
        await env.DB.prepare('UPDATE current_invite SET heartbeat=max(heartbeat,?) WHERE id=1')
            .bind(+stamp)
            .run();
        return reply(200);
    }
    const data: unknown = JSON.parse(body || 'null');
    if (!validUpdate(data)) return reply(400);
    if (data.status === 'active' && data.changed > Date.now() + 90000) return reply(400);
    const result = await env.DB.prepare(
        'UPDATE current_invite SET status=?,code=?,changed=?,version=? WHERE id=1 AND version<?',
    )
        .bind(
            data.status,
            data.status === 'active' ? data.code : null,
            data.status === 'active' ? data.changed : 0,
            +stamp,
            +stamp,
        )
        .run();
    return reply(result.meta.changes ? 200 : 409);
}
export async function monitor(env: Env) {
    const now = Date.now();
    await env.DB.batch([
        env.DB.prepare('DELETE FROM mail_links WHERE issued<?').bind(now - day),
        env.DB.prepare('DELETE FROM receipts WHERE stamp<?').bind(now - 300000),
        env.DB.prepare("DELETE FROM metrics WHERE day<date('now','-90 days')"),
        env.DB.prepare('DELETE FROM rotations WHERE version<?').bind(now - 90 * day),
    ]);
    const s = await state(env);
    if (!s || !env.DISCORD_WEBHOOK) return;
    const warning =
        now - s.heartbeat > 900000
            ? 'WhatsApp heartbeat missing'
            : stale(s) && now - s.version > 300000
              ? 'Invite unavailable or overdue'
              : '';
    if (warning === s.alert) return;
    const res = await fetch(env.DISCORD_WEBHOOK, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            content: 'AI Society • ' + (warning || 'Join service recovered'),
            allowed_mentions: { parse: [] },
        }),
    });
    if (res.ok)
        await env.DB.prepare('UPDATE current_invite SET alert=? WHERE id=1').bind(warning).run();
}
export default {
    async fetch(r: Request, env: Env, ctx: ExecutionContext) {
        const path = new URL(r.url).pathname;
        try {
            if (r.method==='GET' && path==='/mode') {
                const row=await env.DB.prepare('SELECT mode,parent_done,general_done FROM admission_control WHERE id=1').first<State>();
                if(!row) return reply(503);
                return Response.json({emailOnly:row.mode==='lockdown'||!settled(row)}, {headers:{...headers,'access-control-allow-origin':'https://'+env.HOST}});
            }
            if (r.method === 'POST' && (path === '/email' || path === '/redeem'))
                return await emailFallback(r, env, path === '/redeem');
            if (path === '/join' && r.method === 'POST') return await join(r, env, ctx);
            if (path === '/health' && r.method === 'GET') {
                const s = await state(env);
                return s && !stale(s) ? reply(200, { ready: true }) : reply(503, { ready: false });
            }
            if (
                [
                    'PUT /internal/invite',
                    'POST /internal/heartbeat',
                    'GET /internal/admission',
                    'POST /internal/admission-ack',
                    'GET /internal/stats',
                    'GET /internal/mail-check',
                ].includes(r.method + ' ' + path)
            )
                return await internal(r, env, path);
            return reply(404);
        } catch {
            return path === '/join' ? back(env, 'offline') : reply(503);
        }
    },
    async scheduled(_event: ScheduledController, env: Env) {
        await monitor(env);
    },
} satisfies ExportedHandler<Env>;
