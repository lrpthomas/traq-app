import { expect, test } from '@playwright/test';
import { startStaticServer } from './2026-10-20_static-server';

test('Canopy settings requires explicit identity/project and defaults to manual; all remote traffic is intercepted', async ({ browser }) => {
  const server = await startStaticServer('out');
  const context = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: 'block' });
  const user = { id: '00000000-0000-4000-8000-000000000001', email: 'synthetic@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-10-27T00:00:00Z' };
  const token = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'), Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'synthetic-signature'].join('.');
  let lists = 0, puts = 0;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === server.baseURL) return route.continue();
    if (url.origin !== 'https://synthetic-canopy.supabase.co') return route.abort('blockedbyclient');
    if (url.pathname === '/auth/v1/token') return route.fulfill({ json: { user, access_token: token, token_type: 'bearer', expires_in: 3600, refresh_token: 'synthetic-refresh-only' } });
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    if (url.pathname === '/rest/v1/projects') return route.fulfill({ json: [{ id: '00000000-0000-4000-8000-000000000002', name: 'Synthetic map project' }] });
    if (url.pathname === '/rest/v1/rpc/app_sync_list') { lists++; return route.fulfill({ json: { records: [], hasMore: false, nextAfterId: null } }); }
    if (url.pathname === '/rest/v1/rpc/app_sync_put') { puts++; return route.fulfill({ status: 403, json: { message: 'Synthetic denied write' } }); }
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204 });
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, socket => socket.close());
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await page.goto(server.baseURL + '/settings');
    await expect.poll(async () => ({ text: await page.locator('body').innerText(), errors: pageErrors })).toMatchObject({ text: expect.stringContaining('Disconnected. Saved assessments'), errors: [] });
    await expect(page.getByLabel('Canopy sync mode')).toHaveValue('manual');
    await page.getByText('Canopy backend setup', { exact: true }).click();
    await page.getByLabel('Supabase project URL').fill('https://synthetic-canopy.supabase.co');
    await page.getByLabel('Public publishable or anon key').fill('sb_publishable_synthetic');
    await page.getByLabel('Canopy email').fill(user.email);
    await page.getByLabel('Canopy password').fill('synthetic-password-never-sent');
    await page.getByRole('button', { name: 'Connect Canopy account' }).click();
    await expect(page.getByLabel('Canopy project')).toBeVisible();
    await expect(page.getByLabel('Canopy project')).toHaveValue('');
    await page.getByLabel('Canopy project').selectOption('00000000-0000-4000-8000-000000000002');
    await page.waitForTimeout(2200); expect(lists).toBe(0);
    await page.getByRole('button', { name: 'Sync now', exact: true }).click();
    await expect.poll(() => lists).toBe(1);
    await expect(page.getByText(/Last successful exchange:/)).toBeVisible();
    await page.getByLabel('Canopy sync mode').selectOption('reviewed');
    await expect(page.getByRole('button', { name: 'Preview changes' })).toBeVisible();
    await expect.poll(() => lists).toBe(2);
    expect(puts).toBe(0);
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(page.getByText('Disconnected. Saved assessments and pending changes remain on this device.')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Disconnected. Saved assessments and pending changes remain on this device.')).toBeVisible();
    expect(puts).toBe(0);
  } finally { await context.close(); await server.close(); }
});
