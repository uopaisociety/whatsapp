import { createHash } from 'node:crypto';

// Full-message SHA-256 is the only text signal allowed to trigger enforcement.
// SimHash over three-word sequences is used solely to queue human review.
export type Print = { digest: string; sketch: string; words: number };
export function fingerprint(text: string): Print | undefined {
    if (text.length < 65 || text.length > 49000) return;
    const words = text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\p{Cf}\u034f\ufe00-\ufe0f]/gu, '')
        .replace(/(?:https?:\/\/|www\.|(?:chat\.whatsapp\.com|wa\.link|wa\.me)\/)\S+/gu, ' ')
        .replace(/(?:^|[\s:(])(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}\/\S*/gu, ' ')
        .replace(/(?:^|[^\p{L}\p{N}])\+?\d(?:[ ().-]{0,4}\d){7,14}(?!\d)/gu, ' ')
        .replace(/['’]/gu, '')
        .match(/[\p{L}\p{N}]+/gu);
    if (!words || words.length < 12 || words.length > 400 || words.join('').length < 65) return;
    const digest = createHash('sha256').update(words.join(' ')).digest('hex');
    const votes = new Int16Array(256);
    for (let i = 2; i < words.length; i++) {
        const bytes = createHash('sha256')
            .update(words.slice(i - 2, i + 1).join(' '))
            .digest();
        for (let b = 0; b < 256; b++) votes[b] += bytes[b >> 3] & (1 << (b % 8)) ? 1 : -1;
    }
    const bits = Buffer.alloc(32);
    for (let i = 0; i < 256; i++) if (votes[i] > 0) bits[i >> 3] |= 1 << (i % 8);
    return { digest, sketch: bits.toString('hex'), words: words.length };
}
export function parseCampaigns(raw: string): Print[] {
    const rows = JSON.parse(raw);
    if (
        !Array.isArray(rows) ||
        !rows.length ||
        rows.length > 500 ||
        rows.some(
            (r) =>
                !r ||
                !Number.isInteger(r.words) ||
                r.words < 12 ||
                r.words > 400 ||
                ![r.digest, r.sketch].every(
                    (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s),
                ),
        )
    )
        throw Error('Invalid private campaign registry');
    return rows;
}

export function classify(text: string, approved?: ReadonlySet<string>, seeds: Print[] = []) {
    const print = fingerprint(text);
    if (!print) return;
    if (seeds.some((s) => s.digest === print.digest) || approved?.has(print.digest))
        return { kind: 'exact' as const, print };
    for (const seed of seeds) {
        if (Math.min(seed.words, print.words) < 0.8 * Math.max(seed.words, print.words)) continue;
        let distance = 0;
        for (let i = 0; i < 64; i++) {
            let x = parseInt(seed.sketch[i], 16) ^ parseInt(print.sketch[i], 16);
            while (x) {
                distance++;
                x &= x - 1;
            }
        }
        if (distance <= 46) return { kind: 'review' as const, print };
    }
}
