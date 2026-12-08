import { test, expect } from '@playwright/test';

const syntheticUser = {
  id: 'user-audit-mobile',
  email: 'audit@example.invalid',
  full_name: 'Audit User',
  telegram_chat_id: null,
};

const apiFixtures: Record<string, unknown> = {
  '/auth/me': syntheticUser,
  '/dashboard/summary': {
    total_liquid_cash: 0,
    vault_locked_cash: 0,
    operational_free_cash: 0,
    days_remaining: 10,
    daily_safe_runway: 0,
    health_status: 'HEALTHY',
    upcoming_bills: [],
  },
  '/accounts': [{ id: 'account-audit', name: 'Synthetic account', account_type: 'BANK', current_balance: 0, is_active: true }],
  '/vaults': [],
  '/categories': [],
  '/transactions': { items: [], total: 0, page: 1, page_size: 20, total_pages: 1 },
  '/settings': {
    telegram: { is_connected: false, telegram_chat_id: null, bot_username: '' },
    ai: { is_custom_ai_enabled: false, provider: 'SYSTEM', protocol: null, base_url: null, model: '', has_api_key: false },
  },
  '/analytics/spending-breakdown': {
    period: 'daily',
    daily_safe_runway: 0,
    total_spent_in_period: 0,
    items: [],
  },
  '/analytics/cashflow-summary': null,
  '/chat/messages': [],
};

async function installMockApi(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    localStorage.setItem('rezekify_auth_token', 'synthetic-audit-token');
    localStorage.setItem('auth_token', 'synthetic-audit-token');
    localStorage.setItem('theme', 'dark');
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/v1/')) {
      const fixturePath = Object.keys(apiFixtures).find((path) => url.pathname.endsWith(path));
      if (!fixturePath) return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
      const body = apiFixtures[fixturePath];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    if (url.origin !== 'http://127.0.0.1:5173') return route.abort();
    return route.continue();
  });
}

async function expectTargetsAtLeast38(page: import('@playwright/test').Page, selectors: string[]) {
  for (const selector of selectors) {
    const targets = page.locator(selector);
    const count = await targets.count();
    expect(count, `${selector} has at least one target`).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const box = await targets.nth(index).boundingBox();
      expect(box, `${selector} target ${index} has a layout box`).not.toBeNull();
      expect(box!.width, `${selector} target ${index} width`).toBeGreaterThanOrEqual(38);
      expect(box!.height, `${selector} target ${index} height`).toBeGreaterThanOrEqual(38);
    }
  }
}

test('mobile account controls and affected targets', async ({ page }) => {
  await installMockApi(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/dashboard');

  const profile = page.getByRole('button', { name: 'Akun Audit User' });
  const logout = page.getByRole('button', { name: 'Keluar', exact: true });
  await expect(profile).toBeVisible();
  await expect(logout).toBeVisible();
  await expect(page.locator('header').getByText('Rezekify')).toBeVisible();
  await expectTargetsAtLeast38(page, [
    'header button[aria-label="Akun Audit User"]',
    'header button[aria-label="Keluar"]',
    'button[aria-label="Pilih struk belanja"]',
    'button[aria-label="Rekam pesan suara"]',
    '[role="tablist"] [role="tab"]',
  ]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await profile.focus();
  await expect(profile).toBeFocused();
  await page.keyboard.press('Enter');
  const profileDialog = page.getByRole('dialog');
  await expect(profileDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(profileDialog).toBeHidden();
  await page.screenshot({ path: 'test-results/audit-remediation-mobile.png', fullPage: true });
  await logout.click();
  await expect(page).not.toHaveURL(/\/dashboard/);
  await expect(page.getByRole('button', { name: 'Masuk ke Rezekify', exact: true })).toBeVisible();
});

test('desktop dashboard remains usable', async ({ page }) => {
  await installMockApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/dashboard');

  const desktopProfile = page.getByRole('button', { name: 'Buka Profil Pengguna' });
  await expect(desktopProfile).toBeVisible();
  await expect(page.getByRole('button', { name: /Ringkasan/i })).toBeVisible();
  await expectTargetsAtLeast38(page, [
    'button[aria-label="Buka Profil Pengguna"]',
    'button[aria-label="Keluar (Logout)"]',
  ]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await desktopProfile.focus();
  await expect(desktopProfile).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.screenshot({ path: 'test-results/audit-remediation-desktop.png', fullPage: true });
});

test('touched motion respects reduced-motion mode', async ({ page }) => {
  await installMockApi(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/dashboard');
  await expect(page.getByRole('button', { name: 'Akun Audit User' })).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Pilih rentang waktu analitik' })).toBeVisible();
  await expect(page.getByTestId('expense-charts-card')).toBeVisible();

  const durations = await page.locator('button, [role="tab"], main, header, aside').evaluateAll((elements) =>
    elements.flatMap((element) => {
      const style = getComputedStyle(element);
      const transitionDuration = style.transitionDuration.split(',').map((value) => value.trim());
      const animationDuration = style.animationDuration.split(',').map((value) => value.trim());
      return [...transitionDuration, ...animationDuration].map((duration) =>
        duration.endsWith('ms') ? Number.parseFloat(duration) : Number.parseFloat(duration) * 1000
      );
    })
  );
  expect(durations.length).toBeGreaterThan(0);
  expect(durations.every((duration) => duration <= 250)).toBe(true);
});
