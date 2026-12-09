import { requireCode, day, type Update } from '../shared';
export interface Snapshot {
    code: string;
    changed: number;
    phase: 'ready' | 'pending' | 'uncertain';
    due: number;
}
export interface Ports {
    read(): Promise<string | undefined>;
    revoke(): Promise<unknown>;
    save(s: Snapshot): void;
    publish(s: Update): Promise<void>;
}
export function next(now: number) {
    const atFour = Math.floor(now / day) * day + 4 * 3600000;
    return atFour > now ? atFour : atFour + day;
}
// A pending publish always takes priority over starting another reset.
export async function reconcile(p: Ports, last: Snapshot | undefined, now: number, force = false) {
    const current = requireCode(await p.read());
    const publish = async (s: Snapshot) => {
        p.save({ ...s, phase: 'pending' });
        await p.publish({ status: 'active', code: s.code, changed: s.changed });
        const ready: Snapshot = { ...s, phase: 'ready' };
        p.save(ready);
        return ready;
    };
    if (!last || last.code !== current)
        return publish({ code: current, changed: now, phase: 'pending', due: next(now) });
    if (last.phase === 'uncertain')
        throw Error('Reset unresolved. Inspect the community before resuming.');
    if (last.phase === 'pending' || (!force && now < last.due)) return publish(last);
    await p.publish({ status: 'rotating' });
    p.save({ ...last, phase: 'uncertain' });
    try {
        await p.revoke();
    } catch {
        /* A timeout does not establish whether the reset happened. */
    }
    const observed = requireCode(await p.read());
    if (observed === current) throw Error('Reset unresolved. No automatic retry.');
    return publish({ code: observed, changed: now, phase: 'pending', due: next(now) });
}
