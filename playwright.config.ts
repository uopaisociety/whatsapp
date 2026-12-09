import { defineConfig } from '@playwright/test';
export default defineConfig({
    testDir: './e2e',
    workers: 1,
    use: {
        baseURL: 'http://127.0.0.1:4176/join/',
        channel: process.env.CHROME_CHANNEL || undefined,
    },
    globalSetup: './e2e/setup.ts',
    projects: [
        { name: 'mobile', use: { viewport: { width: 390, height: 844 } } },
        { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    ],
});
