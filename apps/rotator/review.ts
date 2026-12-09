import { sign, signedPost } from '../shared';
export type Evidence = {
    id: string;
    sent: number;
    age: number;
    sender: string;
    url: string;
    text: string;
};
export type Action = {
    id: string;
    deletion: 'Deletion requested' | 'Deletion unconfirmed';
    removal: 'Removed' | 'Removal unconfirmed' | 'Skipped';
};
export interface Review {
    record: (data: Evidence) => Promise<boolean>;
    update: (data: Action) => Promise<void>;
}
export function reviewConfig(env: NodeJS.ProcessEnv): Review | undefined {
    const { SPAM_LOG_URL: url, SPAM_LOG_KEY: key } = env;
    if (
        !url ||
        !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url) ||
        !key ||
        !/^[a-f0-9]{64}$/.test(key)
    )
        return;
    async function write(action: string, data: Evidence | Action) {
        const res = await fetch(url!, {
            method: 'POST',
            redirect: 'manual',
            headers: { 'Content-Type': 'application/json' },
            body: await signedPost(await sign(key!, 'apps-v1:moderation'), 'moderation', {
                action,
                ...data,
            }),
            signal: AbortSignal.timeout(18000),
        });
        let receipt = res;
        if (res.status === 302 || res.status === 303) {
            const target = new URL(res.headers.get('location') || '');
            if (
                target.origin !== 'https://script.googleusercontent.com' ||
                target.username ||
                target.password
            )
                throw Error('Unexpected redirect');
            receipt = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(8000) });
        }
        if (!receipt.ok) throw Error('Review log unavailable');
        return (await receipt.text()).trim();
    }
    return {
        async record(data) {
            const reply = await write('record', data);
            if (reply === 'duplicate') return false;
            const match = /^recorded:(\d{1,7})$/.exec(reply);
            if (!match || Number(match[1]) < 4) throw Error('Missing incident receipt');
            return true;
        },
        async update(data) {
            if ((await write('update', data)) !== 'updated') throw Error('Update failed');
        },
    };
}
