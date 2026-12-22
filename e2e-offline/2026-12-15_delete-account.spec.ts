import { expect, test } from '@playwright/test';
import { startStaticServer } from './2026-10-20_static-server';

test('Settings Delete Account modal enforces offline refusal, DELETE confirmation, and signs out on 200', async ({
  browser,
}) => {
  const server = await startStaticServer('out');
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 },
    serviceWorkers: 'block',
  });

  const user = {
    id: '00000000-0000-4000-8000-000000000099',
    email: 'synthetic-traq@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: { name: 'Synthetic Arborist' },
    created_at: '2026-12-15T00:00:00Z',
  };

  const token = [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(
      JSON.stringify({
        sub: user.id,
        email: user.email,
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    ).toString('base64url'),
    'synthetic-signature',
  ].join('.');

  let deleteCalls = 0;
  let lastDeleteBody: unknown = null;
  let lastAuthHeader: string | undefined;

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === server.baseURL) return route.continue();

    if (url.pathname.endsWith('/auth/v1/token')) {
      return route.fulfill({
        json: {
          user,
          access_token: token,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'synthetic-refresh-token',
        },
      });
    }
    if (url.pathname.endsWith('/auth/v1/user')) {
      return route.fulfill({ json: user });
    }
    if (url.pathname.endsWith('/rest/v1/users')) {
      return route.fulfill({
        json: {
          id: user.id,
          email: user.email,
          display_name: 'Synthetic Arborist',
          avatar_url: null,
        },
      });
    }
    if (url.pathname.endsWith('/auth/v1/logout')) {
      return route.fulfill({ status: 204 });
    }
    if (url.pathname.endsWith('/functions/v1/delete-account')) {
      deleteCalls++;
      lastAuthHeader = route.request().headers()['authorization'];
      lastDeleteBody = route.request().postDataJSON();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ deleted: true }),
      });
    }
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket(/.*/, (socket) => socket.close());

  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  try {
    // Sign in via /login redirecting to /settings
    await page.goto(server.baseURL + '/login/?redirect=/settings/');
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill('synthetic-password');
    await page.getByRole('button', { name: 'Sign In' }).click();

    await expect(page).toHaveURL(/\/settings\/?$/);
    await expect(page.getByText(`Signed in as ${user.email}`)).toBeVisible();

    // Open Delete Account modal while offline -> honest refusal, disabled submit
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Delete Account' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/You are offline/i)).toBeVisible();
    await dialog.getByLabel(/Type DELETE/i).fill('DELETE');
    await expect(
      dialog.getByRole('button', { name: 'Permanently Delete Account' }),
    ).toBeDisabled();
    expect(deleteCalls).toBe(0);

    // Go back online and complete deletion
    await context.setOffline(false);
    await expect(
      dialog.getByRole('button', { name: 'Permanently Delete Account' }),
    ).toBeEnabled();
    await dialog.getByRole('button', { name: 'Permanently Delete Account' }).click();

    await expect.poll(() => deleteCalls).toBe(1);
    expect(lastAuthHeader).toBe(`Bearer ${token}`);
    expect(lastDeleteBody).toEqual({ confirm: 'DELETE' });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page.getByText('Your TRAQ cloud account has been permanently deleted and you have been signed out.'),
    ).toBeVisible();
    await expect(page.getByText(/Not signed in to a TRAQ cloud account/i)).toBeVisible();
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
    await server.close();
  }
});
