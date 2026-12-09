# AI Society Join

A low-friction route into the University of Portsmouth AI Society WhatsApp Community. The permanent entry point is [GitHub Pages](https://uopaisociety.github.io/join/) once published. The page contains no WhatsApp invite.

## How it works

1. A static page renders a managed Turnstile challenge. The browser submits the token directly to the [Worker](https://uopaisociety-join.uopaisociety.workers.dev/health).
2. The Worker rate-limits requests, validates the token with Cloudflare, checks the origin, hostname and action, and redirects the browser to the current WhatsApp invite. It returns visitors to the site if verification fails or the link is unavailable.
3. A separate Baileys service uses a linked Community admin account. It reads the parent Community code, synchronises every 15 minutes and schedules a reset at 04:00 UTC. The first sync publishes the existing code. The first interval can be shorter than a day.
4. Before resetting, the service pauses redirects. It records an uncertain operation in SQLite, then reads back the WhatsApp code. A failed publication is retried without another reset. A successful redirect is counted separately from an actual WhatsApp join, which this service cannot observe.

An invite can be copied after verification. Rotation shortens its useful life but cannot stop all spam. Review other public subgroup links as well. Baileys is unofficial. WhatsApp may restrict linked accounts or change protocol behaviour. Keep an independent human admin. Test in a disposable Community first.

## Development

Use Node 22.22.1 and pnpm 10.28.2. The production site key and Worker origin are public. Never put a secret in a Vite variable.

~~~sh
pnpm install --frozen-lockfile
pnpm check
pnpm exec playwright install chromium
pnpm exec playwright test
pnpm dev
~~~

The dev page defaults to offline. Browser tests use a simulated widget and intercepted POST. Unit tests run against local SQLite and simulated WhatsApp responses. No live reset is part of CI. To use an installed Chrome set CHROME_CHANNEL=chrome. For local D1 run `pnpm exec wrangler d1 migrations apply uopaisociety-join --local --config apps/worker/wrangler.jsonc` before `pnpm worker`.

See [operations](docs/OPERATIONS.md) for pairing, approval gates, deployment and incident recovery.
