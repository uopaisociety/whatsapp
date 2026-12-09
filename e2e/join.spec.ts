import { expect, test } from '@playwright/test';
test('verified browser submits to the Worker and handles maintenance', async ({ page }, info) => {
    await page.route('https://challenges.cloudflare.com/**', (route) =>
        route.fulfill({
            contentType: 'text/javascript',
            body: `window.turnstile={render:(selector,opts)=>{
 const input=document.createElement('input');input.type='hidden';input.name='cf-turnstile-response';input.value='simulation';document.querySelector(selector).appendChild(input);opts.callback()}}`,
        }),
    );
    await page.route('https://worker.invalid/join', async (route) => {
        expect(route.request().headers().origin).toBe('http://127.0.0.1:4176');
        expect(route.request().method()).toBe('POST');
        expect(route.request().postData()).toBe('cf-turnstile-response=simulation');
        await route.fulfill({
            status: 303,
            headers: { location: 'http://127.0.0.1:4176/join/?error=offline' },
        });
    });
    await page.goto('./');
    await expect(page.getByRole('button', { name: /Join on WhatsApp/ })).toBeEnabled();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: 'test-results/' + info.project.name + '.png', fullPage: true });
    await page.getByText('Privacy', { exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByText('Close', { exact: true }).click();
    await page.getByRole('button', { name: /Join on WhatsApp/ }).click();
    await expect(page.getByText(/temporarily paused/)).toBeVisible();
    await page.getByText('Try again').click();
    await expect(page.getByRole('button', { name: /Join on WhatsApp/ })).toBeEnabled();
});
test('blocked challenge cannot submit', async ({ page }) => {
    await page.route('https://challenges.cloudflare.com/**', (route) => route.abort());
    await page.goto('./');
    await expect(page.getByText(/could not finish/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Join on WhatsApp/ })).toBeDisabled();
});
