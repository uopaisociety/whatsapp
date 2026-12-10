import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { roster, relay, type Society } from './societies';
import { openLedger } from './society-ledger';
import { moderator, type ModerationSocket, type ConfirmedIncident } from './moderation';
import type { Review } from './review';
import type { Print } from './campaigns';
import type { BaileysEventMap } from 'baileys';

export const networkConfig = (path: string | undefined, parent: string, general: string) =>
    roster(
        path
            ? readFileSync(path, 'utf8')
            : JSON.stringify({
                  version: 1,
                  societies: [
                      {
                          name: 'ai-society',
                          community: parent,
                          general,
                          localModeration: true,
                          policy: 'remove',
                      },
                  ],
              }),
        parent,
        general,
    );

export function prepareNetwork(config: Society[], dir: string, seeds: Print[], review: Review) {
    const ledger = openLedger(resolve(dir, 'society-cases.sqlite'));
    const cleanup = setInterval(() => {
        try {
            ledger.sweep();
        } catch {
            console.warn('Society case expiry unavailable');
        }
    }, 300000).unref();
    const attach = (sock: ModerationSocket, connected: () => boolean) => {
        const deliver = relay(sock, config, ledger, connected);
        let running = false,
            again = false;
        async function drain() {
            if (running) {
                again = true;
                return;
            }
            running = true;
            try {
                do {
                    again = false;
                    for (const e of ledger.active()) {
                        if (!connected()) break;
                        await deliver(e);
                    }
                } while (again && connected());
            } catch {
                console.warn('Partner case checks temporarily unavailable');
            } finally {
                running = false;
            }
        }
        const receiver = (source: string) => async (e: ConfirmedIncident) => {
            ledger.register(source, e.id, e.phone, e.sent, e.reason);
            void drain();
        };
        const handlers = new Map(
            config
                .filter((s) => s.localModeration && s.name !== 'ai-society')
                .map((s) => [
                    s.general,
                    moderator(
                        sock,
                        s.community,
                        s.general,
                        {
                            get approved() {
                                return review.approved;
                            },
                            record: async (data) => ledger.originRecord(s.name, data),
                            update: async (data) => {
                                if (ledger.originUpdate(s.name, data).changes !== 1)
                                    throw Error('Missing source receipt');
                            },
                        },
                        undefined,
                        undefined,
                        seeds,
                        receiver(s.name),
                        true,
                    ),
                ]),
        );
        return {
            home: receiver('ai-society'),
            drain,
            partner: async (batch: BaileysEventMap['messages.upsert']) => {
                if (batch.type !== 'notify' || batch.requestId || !connected()) return;
                for (const msg of batch.messages) {
                    const handle = handlers.get(msg.key.remoteJid || '');
                    if (handle) await handle({ ...batch, messages: [msg] });
                }
            },
        };
    };
    return Object.assign(attach, {
        close: () => {
            clearInterval(cleanup);
            ledger.close();
        },
    });
}
