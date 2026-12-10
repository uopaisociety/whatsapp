import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomBytes } from 'node:crypto';
import type { Evidence, Action } from './review';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export type ListedCase = { source: string; id: string; token: string; at: number; reason: string };
export const retention = 14 * 86400;
const realClock = () => Math.floor(Date.now() / 1000);
export function openLedger(path: string, clock = realClock) {
    let secret: Buffer;
    if (path === ':memory:') secret = randomBytes(32);
    else {
        const key = path + '.key';
        if (!existsSync(key) && !existsSync(path)) {
            try {
                writeFileSync(key, randomBytes(32), { mode: 0o600, flag: 'wx' });
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
            }
        }
        secret = readFileSync(key);
        if (secret.length !== 32) throw Error('Invalid private list key');
    }
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS cases(source TEXT,id TEXT,token TEXT,at INTEGER,reason TEXT,withdrawn INTEGER DEFAULT 0,
        PRIMARY KEY(source,id)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS active_token ON cases(token,withdrawn,at);
        CREATE TABLE IF NOT EXISTS deliveries(source TEXT,id TEXT,target TEXT,at INTEGER,outcome TEXT,
        PRIMARY KEY(source,id,target)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS origin_receipts(source TEXT,id TEXT,at INTEGER,age_minutes INTEGER,
          reason TEXT,proof TEXT,deletion TEXT,removal TEXT,PRIMARY KEY(source,id)) WITHOUT ROWID;`);
    function sweep() {
        db.prepare('DELETE FROM deliveries WHERE at<?').run(clock() - retention);
        db.prepare('DELETE FROM cases WHERE at<?').run(clock() - retention);
        db.prepare('DELETE FROM origin_receipts WHERE at<?').run(clock() - retention);
    }
    sweep();
    const token = (phone: string) => {
        if (!/^\d{1,15}@s\.whatsapp\.net$/.test(phone)) throw Error('Invalid verified account');
        return createHmac('sha256', secret)
            .update('society-case-v1:' + phone)
            .digest('hex');
    };
    return {
        token,
        // The shared campaign registry does not require copying another society's messages to the home Sheet.
        originRecord: (s: string, d: Evidence) =>
            db
                .prepare(
                    "INSERT OR IGNORE INTO origin_receipts VALUES(?,?,?,?,?,?,'pending','pending')",
                )
                .run(
                    s,
                    d.id,
                    clock(),
                    d.age,
                    d.url === 'Exact message fingerprint' ? 'campaign' : 'registered destination',
                    createHmac('sha256', secret)
                        .update('proof:' + d.text)
                        .digest('hex'),
                ).changes === 1,
        originUpdate: (s: string, a: Action) =>
            db
                .prepare('UPDATE origin_receipts SET deletion=?,removal=? WHERE source=? AND id=?')
                .run(a.deletion, a.removal, s, a.id),
        origins: (s: string) =>
            db
                .prepare(
                    "SELECT datetime(at,'unixepoch') AS utc,id AS incident,age_minutes,reason,deletion,removal FROM origin_receipts WHERE source=? AND at>=? ORDER BY at DESC",
                )
                .all(s, clock() - retention),
        list: (s: string) =>
            db
                .prepare(
                    "SELECT datetime(at,'unixepoch') AS listed_utc,id AS incident,reason,withdrawn FROM cases WHERE source=? AND at>=? ORDER BY at DESC",
                )
                .all(s, clock() - retention),
        affected: (s: string, i: string) =>
            db
                .prepare(
                    'SELECT target,outcome FROM deliveries WHERE source=? AND id=? AND at>=? ORDER BY target',
                )
                .all(s, i, clock() - retention),
        register(s: string, i: string, phone: string, at: number, reason: string) {
            if (
                !/^[a-z][a-z0-9-]{0,39}$/.test(s) ||
                !/^[a-f0-9]{16}$/.test(i) ||
                !['committee-confirmed', 'exact-campaign', 'registered-link'].includes(reason) ||
                !Number.isSafeInteger(at) ||
                at < clock() - 300 ||
                at > clock() + 30
            )
                throw Error('Invalid confirmed case');
            const t = token(phone);
            return (
                db
                    .prepare(
                        'INSERT OR IGNORE INTO cases(source,id,token,at,reason) SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM cases WHERE token=? AND withdrawn=0 AND at>=?)',
                    )
                    .run(s, i, t, at, reason, t, clock() - retention).changes === 1
            );
        },
        active: () =>
            db
                .prepare(
                    'SELECT source,id,token,at,reason FROM cases WHERE withdrawn=0 AND at>=? ORDER BY at DESC',
                )
                .all(clock() - retention) as ListedCase[],
        current: (s: string, i: string) =>
            !!db
                .prepare('SELECT 1 FROM cases WHERE source=? AND id=? AND withdrawn=0 AND at>=?')
                .get(s, i, clock() - retention),
        claim: (s: string, i: string, t: string) =>
            db
                .prepare(
                    `INSERT INTO deliveries VALUES(?,?,?,?,'checking')
            ON CONFLICT(source,id,target) DO UPDATE SET at=excluded.at,outcome='checking'
            WHERE deliveries.outcome IN ('checking','check-unavailable','permission-unverified') AND deliveries.at<excluded.at-300`,
                )
                .run(s, i, t, clock()).changes === 1,
        finish: (s: string, i: string, t: string, o: string) =>
            db
                .prepare('UPDATE deliveries SET outcome=? WHERE source=? AND id=? AND target=?')
                .run(o, s, i, t),
        withdraw: (s: string, i: string) =>
            db.prepare('UPDATE cases SET withdrawn=1 WHERE source=? AND id=?').run(s, i).changes ===
            1,
        report: (t: string) =>
            db
                .prepare(
                    `SELECT datetime(c.at,'unixepoch') AS listed_utc,datetime(d.at,'unixepoch') AS checked_utc,c.source,c.id AS incident,
          d.target,c.reason,d.outcome,c.withdrawn FROM deliveries d JOIN cases c USING(source,id)
          WHERE d.target=? AND c.at>=? ORDER BY d.at DESC`,
                )
                .all(t, clock() - retention),
        sweep,
        close: () => db.close(),
    };
}
export type Ledger = ReturnType<typeof openLedger>;
