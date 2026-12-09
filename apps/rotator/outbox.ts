import { DatabaseSync } from 'node:sqlite';
import type { Action, Evidence, Review } from './review';

// Only spreadsheet delivery can be replayed. Never repeat WhatsApp actions on recovery.
export function openOutbox(path: string, remote: Review) {
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode=WAL;
 PRAGMA synchronous=FULL;
 PRAGMA secure_delete=ON;
 PRAGMA wal_autocheckpoint=64;
 CREATE TABLE IF NOT EXISTS incidents (
 id TEXT PRIMARY KEY, created INTEGER NOT NULL, evidence TEXT, outcome TEXT,
 due INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0, uploaded INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS due_idx ON incidents(due);`);
    const add = db.prepare(
        'INSERT OR IGNORE INTO incidents(id,created,evidence,due) VALUES(?,?,?,?)',
    );
    const finish = db.prepare('UPDATE incidents SET outcome=?,due=? WHERE id=?');
    const next = db.prepare(
        'SELECT * FROM incidents WHERE due<=? AND (evidence IS NOT NULL OR outcome IS NOT NULL) ORDER BY due LIMIT 1',
    );
    const uploaded = db.prepare('UPDATE incidents SET uploaded=1 WHERE id=?');
    const retry = db.prepare('UPDATE incidents SET failures=failures+1,due=? WHERE id=?');
    const done = db.prepare('UPDATE incidents SET evidence=NULL,outcome=NULL WHERE id=?');
    const prune = db.prepare(
        'DELETE FROM incidents WHERE (evidence IS NULL AND outcome IS NULL AND created<?) OR created<?',
    );
    let busy = false;
    let cleanup = 0;
    async function drain() {
        if (busy) return;
        busy = true;
        try {
            const now = Date.now();
            if (now >= cleanup) {
                prune.run(now - 600000, now - 30 * 86400000);
                cleanup = now + 60000;
            }
            const row = next.get(now);
            if (!row) return;
            const id = String(row.id);
            try {
                if (!row.uploaded) {
                    // A duplicate receipt means a previous POST succeeded but the acknowledgement was lost.
                    await remote.record(JSON.parse(String(row.evidence)));
                    uploaded.run(id);
                }
                if (row.outcome) {
                    await remote.update(JSON.parse(String(row.outcome)));
                    done.run(id);
                } else {
                    // An interruption between recording and enforcement leaves the Sheet pending for human review.
                    db.prepare(
                        'UPDATE incidents SET evidence=NULL WHERE id=? AND outcome IS NULL',
                    ).run(id);
                }
            } catch {
                retry.run(
                    Date.now() + Math.min(300000, 2000 * 2 ** Math.min(8, Number(row.failures))),
                    id,
                );
                console.warn('Spreadsheet delivery deferred', id);
            }
        } catch {
            console.warn('Moderation queue temporarily unavailable');
        } finally {
            busy = false;
        }
    }
    // On restart, pending operations have unknown outcomes. Upload only the evidence.
    db.exec('UPDATE incidents SET due=0 WHERE outcome IS NULL AND evidence IS NOT NULL');
    const review: Review = {
        async record(data: Evidence) {
            const now = Date.now();
            if (
                !data.text ||
                data.text.length > 49000 ||
                data.url.length > 49000 ||
                data.sender.length > 49000
            )
                return false;
            return add.run(data.id, now, JSON.stringify(data), now + 120000).changes === 1;
        },
        async update(data: Action) {
            if (finish.run(JSON.stringify(data), Date.now(), data.id).changes !== 1)
                throw Error('Missing incident');
        },
    };
    return { review, drain, close: () => db.close() };
}
