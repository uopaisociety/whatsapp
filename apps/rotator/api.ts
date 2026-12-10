import { canonical, sign, type Update } from '../shared';
let previous = 0;
async function request(method: string, path: string, data?: object) {
    const base = new URL(process.env.WORKER_URL || '');
    if (
        base.protocol !== 'https:' ||
        base.pathname !== '/' ||
        base.search ||
        base.hash ||
        base.username ||
        base.password
    )
        throw Error('Invalid Worker origin');
    const key =
        (path === '/internal/stats' ? process.env.ADMIN_KEY : process.env.SERVICE_KEY) || '';
    const body = data ? JSON.stringify(data) : '';
    const time = String((previous = Math.max(Date.now(), previous + 1)));
    const nonce = crypto.randomUUID();
    const signature = await sign(key, canonical(method, path, time, nonce, body));
    const res = await fetch(new URL(path, base), {
        method,
        body: body || undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
            'content-type': 'application/json',
            'x-time': time,
            'x-nonce': nonce,
            'x-signature': signature,
        },
    });
    if (!res.ok) throw Error('Worker request failed');
    return res.json();
}
export const publish = async (s: Update) => {
    await request('PUT', '/internal/invite', s);
};
export const heartbeat = () => request('POST', '/internal/heartbeat');
export const stats = () => request('GET', '/internal/stats');
export const admission = () => request('GET','/internal/admission') as Promise<{generation:number,parent_done:number,general_done:number}>;
export const acknowledge = (scope:'parent'|'general',generation:number) => request('POST','/internal/admission-ack',{scope,generation});
