export function validCode(value: unknown): value is string {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{16,40}$/.test(value);
}
export function requireCode(value: unknown): string {
    if (!validCode(value)) throw Error('Missing or invalid invite code');
    return value;
}
export type Update = { status: 'active'; code: string; changed: number } | { status: 'rotating' };
export function validUpdate(value: unknown): value is Update {
    if (!value || typeof value !== 'object' || !('status' in value)) return false;
    if (value.status === 'rotating') return Object.keys(value).length === 1;
    return (
        value.status === 'active' &&
        Object.keys(value).length === 3 &&
        'code' in value &&
        validCode(value.code) &&
        'changed' in value &&
        typeof value.changed === 'number' &&
        Number.isSafeInteger(value.changed) &&
        value.changed > 0
    );
}
export const day = 86400000;
export async function sign(secret: string, message: string) {
    if (!secret || secret.length < 32) throw Error('Missing signing secret');
    const utf = new TextEncoder();
    const key = await crypto.subtle.importKey(
        'raw',
        utf.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const bytes = await crypto.subtle.sign('HMAC', key, utf.encode(message));
    return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
export function canonical(method: string, path: string, time: string, nonce: string, body: string) {
    return [method, path, time, nonce, body].join('\n');
}

export async function signedPost(key: string, scope: 'mail' | 'moderation', data: object) {
    const ts = Date.now(),
        nonce = crypto.randomUUID().replaceAll('-', ''),
        payload = JSON.stringify(data);
    const sig = await sign(key, ['v1', scope, ts, nonce, payload].join('\n'));
    return JSON.stringify({ ts, nonce, payload, sig });
}
