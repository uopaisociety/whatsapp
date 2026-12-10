import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
    BufferJSON,
    initAuthCreds,
    proto,
    type AuthenticationState,
    type SignalKeyStore,
} from 'baileys';
import type { Snapshot } from './engine';
export function openStore(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dir, 'session.sqlite'));
    db.exec(
        'PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)',
    );
    const query = db.prepare('SELECT v FROM kv WHERE k=?');
    const upsert = db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)');
    const del = db.prepare('DELETE FROM kv WHERE k=?');
    function get<T>(key: string): T | undefined {
        const row = query.get(key);
        return row ? JSON.parse(String(row.v), BufferJSON.reviver) : undefined;
    }
    function put(key: string, value: unknown) {
        if (value == null) del.run(key);
        else upsert.run(key, JSON.stringify(value, BufferJSON.replacer));
    }
    const creds = get<AuthenticationState['creds']>('credentials') ?? initAuthCreds();
    const keys: SignalKeyStore = {
        async get(type, ids) {
            const values: Record<string, any> = Object.create(null);
            for (const id of ids) {
                const value = get<any>(type + ':' + id);
                if (value != null)
                    values[id] =
                        type === 'app-state-sync-key'
                            ? proto.Message.AppStateSyncKeyData.fromObject(value)
                            : value;
            }
            return values;
        },
        async set(batch) {
            db.exec('BEGIN IMMEDIATE');
            try {
                for (const [type, items] of Object.entries(batch))
                    for (const [id, value] of Object.entries(items ?? {}))
                        put(type + ':' + id, value);
                db.exec('COMMIT');
            } catch (e) {
                db.exec('ROLLBACK');
                throw e;
            }
        },
    };
    return {
        auth: { creds, keys },
        saveCreds: () => put('credentials', creds),
        load: (jid: string) => get<Snapshot>('invite:' + jid),
        save: (jid: string, s: Snapshot) => put('invite:' + jid, s),
        generalDue: (jid: string) => get<number>('general-invite-due:' + jid),
        transition: (jid:string) => get<{generation:number,before:string}>('admission:'+jid),
        saveTransition: (jid:string,generation:number,before:string) => put('admission:'+jid,{generation,before}),
        saveGeneralDue: (jid: string, due: number) => put('general-invite-due:' + jid, due),
        close: () => db.close(),
    };
}
