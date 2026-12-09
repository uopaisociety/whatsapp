import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openOutbox } from '../apps/rotator/outbox';
const event = {
    id: 'a123456789012345',
    age: 10,
    sent: Math.floor(Date.now() / 1000),
    text: 'fixture',
    sender: 'fixture',
    url: 'fixture',
};
const action = { id: event.id, deletion: 'Deletion requested', removal: 'Removed' } as const;
function remote() {
    return { record: vi.fn(async () => true), update: vi.fn(async () => {}) };
}
it('persists before enforcement and never waits for Sheets on record or update', async () => {
    const sheet = remote(),
        q = openOutbox(':memory:', sheet);
    expect(await q.review.record(event)).toBe(true);
    expect(await q.review.record(event)).toBe(false);
    await q.review.update(action);
    expect(sheet.record).not.toHaveBeenCalled();
    expect(sheet.update).not.toHaveBeenCalled();
    await Promise.all([q.drain(), q.drain()]);
    await q.drain();
    expect(sheet.record).toHaveBeenCalledExactlyOnceWith(event);
    expect(sheet.update).toHaveBeenCalledExactlyOnceWith(action);
    expect(await q.review.record(event)).toBe(false);
    q.close();
});
it('retries failed writes and lost receipts without replaying enforcement', async () => {
    vi.useFakeTimers();
    const sheet = remote(),
        q = openOutbox(':memory:', sheet);
    try {
        sheet.record.mockRejectedValueOnce(Error()).mockResolvedValueOnce(false);
        sheet.update.mockRejectedValueOnce(Error());
        await q.review.record(event);
        await q.review.update(action);
        await q.drain();
        expect(sheet.update).not.toHaveBeenCalled();
        vi.advanceTimersByTime(3000);
        await q.drain();
        vi.advanceTimersByTime(5000);
        await q.drain();
        expect(sheet.record).toHaveBeenCalledTimes(2);
        expect(sheet.update).toHaveBeenCalledTimes(2);
    } finally {
        q.close();
        vi.useRealTimers();
    }
});
it('recovers evidence after restart without inventing a removal outcome', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-test-')),
        path = join(dir, 'log.sqlite'),
        sheet = remote();
    try {
        const q = openOutbox(path, sheet);
        await q.review.record(event);
        q.close();
        const restarted = openOutbox(path, sheet);
        await restarted.drain();
        expect(sheet.record).toHaveBeenCalledExactlyOnceWith(event);
        expect(sheet.update).not.toHaveBeenCalled();
        expect(await restarted.review.record(event)).toBe(false);
        restarted.close();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
it.each(['record', 'update'] as const)(
    'recovers both fields after a failed %s and a day offline',
    async (stage) => {
        vi.useFakeTimers();
        const dir = mkdtempSync(join(tmpdir(), 'queue-test-')),
            path = join(dir, 'log.sqlite'),
            sheet = remote();
        let q = openOutbox(path, sheet);
        try {
            sheet[stage].mockRejectedValueOnce(Error('offline'));
            await q.review.record(event);
            await q.review.update(action);
            await q.drain();
            q.close();
            vi.advanceTimersByTime(86400000);
            q = openOutbox(path, sheet);
            await q.drain();
            await q.drain();
            expect(sheet.record).toHaveBeenLastCalledWith(event);
            expect(sheet.update).toHaveBeenLastCalledWith(action);
            expect(sheet.record).toHaveBeenCalledTimes(stage === 'record' ? 2 : 1);
            expect(sheet.update).toHaveBeenCalledTimes(stage === 'update' ? 2 : 1);
        } finally {
            q.close();
            vi.useRealTimers();
            rmSync(dir, { recursive: true, force: true });
        }
    },
);
it('uploads evidence even if enforcement stalls, then delivers a late outcome', async () => {
    vi.useFakeTimers();
    const sheet = remote(),
        q = openOutbox(':memory:', sheet);
    try {
        await q.review.record(event);
        vi.advanceTimersByTime(121000);
        await q.drain();
        expect(sheet.record).toHaveBeenCalledExactlyOnceWith(event);
        expect(sheet.update).not.toHaveBeenCalled();
        await q.review.update(action);
        await q.drain();
        expect(sheet.update).toHaveBeenCalledExactlyOnceWith(action);
    } finally {
        q.close();
        vi.useRealTimers();
    }
});
it('promotes only explicitly confirmed local candidates and removes withdrawn approvals', async () => {
    vi.useFakeTimers();
    const digest = 'b'.repeat(64);
    const decisions = vi
        .fn(async (ids: string[]): Promise<string[]> => [])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([event.id]);
    const sheet = { ...remote(), decisions };
    const q = openOutbox(':memory:', sheet);
    try {
        await q.review.record({ ...event, candidate: digest });
        await q.review.update({ id: event.id, deletion: 'Review only', removal: 'Skipped' });
        await q.drain();
        await q.drain();
        expect(sheet.record).toHaveBeenCalledExactlyOnceWith(event);
        expect(decisions).toHaveBeenCalledWith([event.id]);
        expect(q.review.approved?.has(digest)).toBe(false);
        vi.advanceTimersByTime(301000);
        await q.drain();
        expect(q.review.approved?.has(digest)).toBe(true);
        vi.advanceTimersByTime(301000);
        await q.drain();
        expect(q.review.approved?.has(digest)).toBe(false);
        vi.advanceTimersByTime(31 * 86400000);
        await q.drain();
        expect(decisions).toHaveBeenCalledTimes(3);
    } finally {
        q.close();
        vi.useRealTimers();
    }
});
