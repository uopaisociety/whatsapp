import { expect, it, vi } from 'vitest';
import { next, reconcile, type Snapshot } from '../apps/rotator/engine';
import { openStore } from '../apps/rotator/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const now = Date.UTC(2026, 10, 10, 4);
const a = 'A'.repeat(22),
    b = 'B'.repeat(22);
function fixture() {
    let value = a;
    let s: Snapshot = { code: a, changed: now - 86400000, due: now, phase: 'ready' };
    const ports = {
        read: async () => value,
        revoke: vi.fn(async () => {
            value = b;
        }),
        save: (v: Snapshot) => {
            s = v;
        },
        publish: vi.fn(async (_v: unknown) => {}),
    };
    return {
        ports,
        get: () => s,
        tick: () => reconcile(ports, s, now),
        change: () => {
            value = b;
        },
    };
}
it('schedules a fixed UTC boundary across midnight', () => {
    expect(next(now - 1)).toBe(now);
    expect(next(now)).toBe(now + 86400000);
});
it('bootstraps without revoking and preserves age on sync', async () => {
    const { ports } = fixture();
    const first = await reconcile(ports, undefined, now);
    expect(await reconcile(ports, first, now + 1000)).toEqual(first);
    expect(ports.revoke).not.toHaveBeenCalled();
});
it('pauses serving before a reset and verifies the observed code', async () => {
    const f = fixture();
    await f.tick();
    expect(f.ports.publish.mock.calls).toEqual([
        [{ status: 'rotating' }],
        [{ status: 'active', code: b, changed: now }],
    ]);
    expect(f.get().due).toBe(next(now));
});
it('uses an external reset instead of revoking twice', async () => {
    const f = fixture();
    f.change();
    await f.tick();
    expect(f.ports.revoke).not.toHaveBeenCalled();
});
it('stops before reset if the API is down', async () => {
    const f = fixture();
    f.ports.publish.mockRejectedValueOnce(Error());
    await expect(f.tick()).rejects.toThrow();
    expect(f.ports.revoke).not.toHaveBeenCalled();
});
it('retries a failed upload without a second reset', async () => {
    const f = fixture();
    f.ports.publish.mockResolvedValueOnce().mockRejectedValueOnce(Error());
    await expect(f.tick()).rejects.toThrow();
    expect(f.get().phase).toBe('pending');
    await f.tick();
    expect(f.get().phase).toBe('ready');
    expect(f.ports.revoke).toHaveBeenCalledOnce();
});
it('handles timeout after successful reset', async () => {
    const f = fixture();
    f.ports.revoke.mockImplementationOnce(async () => {
        f.change();
        throw Error();
    });
    await f.tick();
    expect(f.get().code).toBe(b);
});
it('blocks ambiguous reset until a changed code is observed', async () => {
    const f = fixture();
    f.ports.revoke.mockRejectedValueOnce(Error());
    await expect(f.tick()).rejects.toThrow();
    await expect(f.tick()).rejects.toThrow();
    f.change();
    await f.tick();
    expect(f.ports.revoke).toHaveBeenCalledOnce();
});
it('persists SQLite credentials, binary keys and in-flight state on restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'join-test-'));
    try {
        const s = openStore(dir);
        s.saveCreds();
        const key = s.auth.creds.noiseKey.private;
        await s.auth.keys.set({ 'pre-key': { '42': s.auth.creds.noiseKey } });
        s.save('test', fixture().get());
        s.close();
        const t = openStore(dir);
        expect(t.auth.creds.noiseKey.private).toEqual(key);
        expect((await t.auth.keys.get('pre-key', ['42']))['42']?.private).toEqual(key);
        expect(t.load('test')).toEqual(fixture().get());
        t.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
