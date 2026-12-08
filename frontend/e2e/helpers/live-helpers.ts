import { expect, type Locator, type Page } from '@playwright/test';
import { checkUserExists, purgeUserByEmail } from './db-cleanup';

export interface LiveTestUser {
  fullName: string;
  email: string;
  password: string;
}

export interface LiveLoginCredentials {
  email: string;
  password: string;
}

export type AccountTypeLabel = 'Bank' | 'E-Wallet' | 'Tunai' | 'PayLater / Kredit';

export interface CreateAccountOptions {
  triggerLocator: Locator;
  name: string;
  typeLabel: AccountTypeLabel;
  initialBalance: string;
}

/**
 * Parses a formatted IDR currency string (e.g. "Rp 1.250.000", "+ Rp 500.000", "- Rp 75.000")
 * into a signed integer.
 */
export function parseRupiahText(text: string): number {
  const normalized = text.replace(/\u2212/g, '-').trim();
  const rpMatch = normalized.match(/([+-])?\s*Rp\.?\s*([+-])?\s*(\d[\d.]*)/i);
  const rawMatch = rpMatch ?? normalized.match(/^([+-])?\s*()(\d[\d.]*)$/);
  if (!rawMatch) {
    throw new Error(`Cannot parse Rupiah text: "${text}"`);
  }

  const signToken = rawMatch[1] || rawMatch[2] || '';
  const magnitude = Number.parseInt(rawMatch[3].replace(/\./g, ''), 10);
  if (!Number.isFinite(magnitude)) {
    throw new Error(`Invalid Rupiah digits in: "${text}"`);
  }

  if (magnitude === 0) return 0;
  return signToken === '-' ? -magnitude : magnitude;
}

async function waitForSurfaceSettled(
  page: Page,
  surfaceSelector: string,
  wrapperSelector: string,
  timeoutMs = 10_000
): Promise<Locator> {
  const surface = page.locator(`${surfaceSelector}:visible`).last();
  await surface.waitFor({ state: 'visible', timeout: timeoutMs });

  await page.waitForFunction(
    async ({ sSel, wSel }) => {
      const surfaces = Array.from(document.querySelectorAll(sSel));
      const active = surfaces.reverse().find((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      });
      if (!active) return false;

      const wrapper = active.closest(wSel);
      const isOpaque = (el: Element | null) => !el || window.getComputedStyle(el).opacity === '1';
      if (!isOpaque(active) || !isOpaque(wrapper)) return false;

      const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const sameRect = (a: DOMRect, b: DOMRect) =>
        a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

      const r1 = active.getBoundingClientRect();
      await nextFrame();
      if (!active.isConnected || !isOpaque(active) || !isOpaque(wrapper)) return false;
      const r2 = active.getBoundingClientRect();
      await nextFrame();
      if (!active.isConnected || !isOpaque(active) || !isOpaque(wrapper)) return false;
      const r3 = active.getBoundingClientRect();

      return sameRect(r1, r2) && sameRect(r2, r3);
    },
    { sSel: surfaceSelector, wSel: wrapperSelector },
    { timeout: timeoutMs }
  );

  return surface;
}

/**
 * Waits for the topmost visible `[role="dialog"]` (and any HeroUI motion wrapper)
 * to finish entering (`opacity === '1'`) with identical bounding boxes across consecutive rAFs.
 */
export async function waitForModalSettled(page: Page, timeoutMs = 10_000): Promise<Locator> {
  return waitForSurfaceSettled(page, '[role="dialog"]', '[data-slot="wrapper"]', timeoutMs);
}

/**
 * Closes the topmost visible dialog via its close button or Escape fallback and waits until hidden.
 */
export async function closeTopDialog(page: Page, dialog: Locator): Promise<void> {
  const closeBtn = dialog
    .locator('button[aria-label="Close"], [data-slot="close-button"]')
    .first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click();
  } else {
    await page.keyboard.press('Escape');
  }
  await expect(dialog).toBeHidden();
}

/**
 * Deterministically selects an option in a HeroUI `<Select>` dropdown,
 * settling any open modal and popover transition before clicking, and waiting for dismissal afterward.
 */
export async function selectHeroOption(
  page: Page,
  trigger: Locator,
  optionMatcher: string | RegExp
): Promise<void> {
  if ((await page.locator('[role="dialog"]:visible').count()) > 0) {
    await waitForModalSettled(page);
  }

  await trigger.waitFor({ state: 'visible' });
  await expect(trigger).toBeEnabled();
  await trigger.scrollIntoViewIfNeeded();

  // Wait for layout/scroll transitions (e.g. modal AnimatePresence or table resize) to settle before opening popover
  await trigger.evaluate(async (el) => {
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const sameRect = (a: DOMRect, b: DOMRect) =>
      a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
    for (let i = 0; i < 30; i++) {
      const y1 = window.scrollY;
      const r1 = el.getBoundingClientRect();
      await nextFrame();
      const y2 = window.scrollY;
      const r2 = el.getBoundingClientRect();
      if (y1 === y2 && sameRect(r1, r2)) break;
    }
  });

  await trigger.click();

  const listbox = await waitForSurfaceSettled(
    page,
    '[role="listbox"]',
    '[data-slot="popover"] > [data-slot="base"]'
  );

  const option = listbox.locator('[role="option"]').filter({ hasText: optionMatcher }).first();
  await option.waitFor({ state: 'visible', timeout: 8_000 });
  const isAlreadySelected = (await option.getAttribute('aria-selected')) === 'true';
  await option.click({ timeout: 15_000 });

  if (isAlreadySelected) {
    // HeroUI Select keeps its popover open when re-clicking an already-selected item under disallowEmptySelection
    try {
      await listbox.waitFor({ state: 'hidden', timeout: 150 });
    } catch {
      await page.keyboard.press('Escape');
    }
  }

  await listbox.waitFor({ state: 'hidden' });
}

/**
 * Opens the Account modal via `triggerLocator`, creates an account via UI,
 * awaits `POST /api/v1/accounts` (200), and verifies the dialog hides cleanly.
 */
export async function createAccountViaUi(
  page: Page,
  opts: CreateAccountOptions
): Promise<void> {
  await opts.triggerLocator.waitFor({ state: 'visible' });
  await opts.triggerLocator.click();

  const dialog = await waitForModalSettled(page);
  await dialog.locator('#account-name').fill(opts.name);
  await dialog
    .locator(`[role="radiogroup"][aria-label="Tipe Akun"] button:has-text("${opts.typeLabel}")`)
    .click();
  await dialog.locator('#initial-balance').fill(opts.initialBalance);

  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/accounts') &&
        res.request().method() === 'POST'
    ),
    dialog.locator('button[type="submit"]:has-text("Simpan Rekening")').click(),
  ]);

  if (response.status() !== 200) {
    const body = await response.text().catch(() => '');
    throw new Error(`Create account failed with ${response.status()}: ${body}`);
  }

  await expect(dialog).toBeHidden();
}

async function ensureAuthPage(page: Page, path: '/login' | '/register'): Promise<void> {
  const onAuthRoute = /\/(login|register)(?:$|\?)/i.test(page.url());
  if (!onAuthRoute || !(await page.locator('#auth-email').isVisible().catch(() => false))) {
    await page.goto(path);
  }
}

async function submitAuthForm(page: Page, submitText: string, endpointPath: string): Promise<void> {
  const submitButton = page.locator(`button[type="submit"]:has-text("${submitText}")`);
  await submitButton.waitFor({ state: 'visible' });
  await expect(submitButton).toBeEnabled();

  const [response] = await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes(endpointPath) && res.request().method() === 'POST'
    ),
    submitButton.click(),
  ]);

  if (!response.ok()) {
    const body = await response.text().catch(() => '');
    throw new Error(`Auth request ${endpointPath} failed with ${response.status()}: ${body}`);
  }

  await expect(page).toHaveURL(/\/dashboard/, { timeout: 15_000 });
}

/**
 * Registers a new user via AuthPage UI and waits for redirect to `/dashboard`.
 */
export async function registerViaUi(page: Page, user: LiveTestUser): Promise<void> {
  await ensureAuthPage(page, '/register');

  await page.getByRole('button', { name: 'Daftar Akun' }).click();
  await expect(page.locator('#auth-fullname')).toBeVisible();

  await page.locator('#auth-fullname').fill(user.fullName);
  await page.locator('#auth-email').fill(user.email);
  await page.locator('#auth-password').fill(user.password);

  await submitAuthForm(page, 'Buat Akun Sekarang', '/api/v1/auth/register');
}

/**
 * Authenticates an existing user via AuthPage UI and waits for redirect to `/dashboard`.
 */
export async function loginViaUi(page: Page, user: LiveLoginCredentials): Promise<void> {
  await ensureAuthPage(page, '/login');

  await page.getByRole('button', { name: 'Masuk (Login)' }).click();
  await expect(page.locator('#auth-fullname')).toBeHidden();

  await page.locator('#auth-email').fill(user.email);
  await page.locator('#auth-password').fill(user.password);

  await submitAuthForm(page, 'Masuk ke Rezekify', '/api/v1/auth/login');
}

/**
 * Logs out via the visible Desktop Sidebar or Mobile Header button and verifies token eviction.
 */
export async function logoutViaUi(page: Page): Promise<void> {
  const logoutBtn = page
    .locator('button[aria-label="Keluar (Logout)"]:visible, button[aria-label="Keluar"]:visible')
    .first();
  await logoutBtn.waitFor({ state: 'visible' });
  await logoutBtn.click();

  await expect(page).toHaveURL(/\/(login)?$/, { timeout: 15_000 });
  const remainingToken = await page.evaluate(
    () => localStorage.getItem('auth_token') || localStorage.getItem('rezekify_auth_token')
  );
  expect(remainingToken).toBeNull();
}

/**
 * Deduplicates tracked test emails, deletes each user from PostgreSQL,
 * and throws with diagnostic details if any purge failed or a record remains.
 */
export async function purgeTrackedUsers(emails: string[]): Promise<void> {
  const uniqueEmails = Array.from(new Set(emails.map((email) => email.trim()).filter(Boolean)));
  const failures: string[] = [];

  for (const email of uniqueEmails) {
    let purged = false;
    try {
      purged = purgeUserByEmail(email);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push(`${email} (purge threw: ${reason})`);
      continue;
    }

    if (!purged) {
      failures.push(`${email} (purge returned false)`);
      continue;
    }

    if (checkUserExists(email)) {
      failures.push(`${email} (still present after purge)`);
    }
  }

  if (failures.length > 0) {
    const message = `Failed to purge tracked E2E user(s): ${failures.join('; ')}`;
    console.error(message);
    throw new Error(message);
  }
}
