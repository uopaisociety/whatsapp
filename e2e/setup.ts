import { createServer } from 'vite';
export default async function setup() {
    process.env.VITE_TURNSTILE_SITE_KEY = 'test';
    process.env.VITE_WORKER_URL = 'https://worker.invalid';
    const server = await createServer({
        root: 'apps/web',
        base: '/join/',
        server: { host: '127.0.0.1', port: 4176, strictPort: true },
    });
    await server.listen();
    return () => server.close();
}
