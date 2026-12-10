import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { WAMessageStubType, type BaileysEventMap } from 'baileys';

const fortnight = 14 * 86400;
const rows = "SELECT datetime(minute,'unixepoch') AS minute_utc, scope, n AS additions FROM counts WHERE minute >= (unixepoch()/60*60)-1209600 ORDER BY minute DESC,scope";
export function readJoinCounts(path: string) {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(rows).all(); } finally { db.close(); }
}

export function openJoinCounts(path: string, parent: string, general: string, started = Date.now()) {
    if (!parent || !general || parent === general) throw Error('Missing separate scopes');
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE IF NOT EXISTS counts(minute INTEGER NOT NULL,scope TEXT CHECK(scope IN ('community','general')) NOT NULL,n INTEGER NOT NULL,PRIMARY KEY(minute,scope)) WITHOUT ROWID");
    const add = db.prepare('INSERT INTO counts VALUES(?,?,?) ON CONFLICT(minute,scope) DO UPDATE SET n=n+excluded.n');
    const expire = db.prepare('DELETE FROM counts WHERE minute<?');
    const seen = new Map<string,number>();
    function sweep(now = Date.now()) {
        expire.run(Math.floor(now/60000)*60-fortnight);
        for (const [key, until] of seen) if (until < now) seen.delete(key);
    }
    sweep(started);
    return {sweep, close: () => db.close(), observe(batch: BaileysEventMap['messages.upsert'], now = Date.now()) {
        if (batch.requestId || !['notify','append'].includes(batch.type)) return;
        for (const msg of batch.messages) {
            const scope = msg.key.remoteJid === parent ? 'community' : msg.key.remoteJid === general ? 'general' : undefined;
            if (!scope || msg.messageStubType !== WAMessageStubType.GROUP_PARTICIPANT_ADD || !msg.key.id) continue;
            const time = Number(msg.messageTimestamp);
            if (!Number.isSafeInteger(time) || time*1000 < started || time*1000 < now-300000 || time*1000 > now+30000) continue;
            // Use the count in this add notification. Never persist its parameters, actor, ID or phone numbers.
            const n = msg.messageStubParameters?.length || 0;
            if (!n) continue;
            const key = createHash('sha256').update(scope+'|'+msg.key.id).digest('hex');
            if (seen.has(key)) continue;
            add.run(Math.floor(time/60)*60,scope,n);
            seen.set(key,time*1000+301000);
        }
    }};
}
