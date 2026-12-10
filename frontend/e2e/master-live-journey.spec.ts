import { test, expect } from '@playwright/test';
import {
  closeTopDialog,
  createAccountViaUi,
  logoutViaUi,
  purgeTrackedUsers,
  registerViaUi,
  selectHeroOption,
  waitForModalSettled,
} from './helpers/live-helpers';

test.describe('Master Full-App User Journey E2E Live Suite', () => {
  const createdEmails: string[] = [];
  const testPassword = 'Password123!';
  const testFullName = 'Master Journey Tester';

  test.afterAll(async () => {
    // Teardown: purge tracked users from PostgreSQL container; cascade deletes all related records
    await purgeTrackedUsers(createdEmails);
  });

  test('executes complete 9-phase continuous user lifecycle against port 80', async ({ page }) => {
    test.setTimeout(60000);

    // Generate unique test email per run to prevent collisions across --repeat-each runs
    const uniqueId = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const testEmail = `e2e_master_${uniqueId}@rezekify.id`;
    createdEmails.push(testEmail);

    // =========================================================================
    // Phase 1: Landing Page
    // =========================================================================
    await page.goto('/');

    const heroHeading = page.getByRole('button', { name: /Buat Akun Gratis/i }).first();
    await expect(heroHeading).toBeVisible();
    await expect(page.getByText('Asisten Keuangan Pribadi')).toBeVisible();

    await heroHeading.click();
    await expect(page).toHaveURL(/\/register/);

    // =========================================================================
    // Phase 2: Registration & Native JWT Authentication
    // =========================================================================
    await expect(page.getByRole('button', { name: 'Daftar Akun' })).toBeVisible();
    await registerViaUi(page, {
      fullName: testFullName,
      email: testEmail,
      password: testPassword,
    });

    const token = await page.evaluate(
      () => localStorage.getItem('auth_token') || localStorage.getItem('rezekify_auth_token')
    );
    expect(token).toBeTruthy();

    // =========================================================================
    // Phase 3: Financial Setup (Liquid Bank & Liability PayLater Accounts)
    // =========================================================================
    // 1. Bank Account (Bank Central Live - Rp 5.000.000)
    const addFirstAccountBtn = page.getByRole('button', { name: /Tambah (Akun|Rekening)/i }).first();
    await expect(addFirstAccountBtn).toBeVisible();
    await createAccountViaUi(page, {
      triggerLocator: addFirstAccountBtn,
      name: 'Bank Central Live',
      typeLabel: 'Bank',
      initialBalance: '5000000',
    });

    // 2. Liability Account (Kredit E2E Live - Rp 500.000)
    const capsuleStrip = page.locator('[data-testid="account-capsule-strip"]');
    await expect(capsuleStrip).toBeVisible();

    await createAccountViaUi(page, {
      triggerLocator: page.getByRole('button', { name: /Tambah (Akun|Rekening)/i }).first(),
      name: 'Kredit E2E Live',
      typeLabel: 'PayLater / Kredit',
      initialBalance: '500000',
    });

    // Verify capsules in capsule strip
    await expect(capsuleStrip.getByText('Bank Central Live:')).toBeVisible();
    await expect(capsuleStrip.getByText('Rp 5.000.000')).toBeVisible();
    await expect(capsuleStrip.getByText('Kredit E2E Live:')).toBeVisible();
    await expect(capsuleStrip.getByText('Tagihan Rp 500.000')).toBeVisible();
    await expect(capsuleStrip.locator('button:has-text("Lunasi")')).toBeVisible();

    // =========================================================================
    // Phase 4: Category Budget Management
    // =========================================================================
    await page.locator('aside button:has-text("Riwayat Transaksi")').click();

    const addCategoryBtn = page.getByRole('button', { name: /Kelola Kategori/i });
    await expect(addCategoryBtn).toBeVisible();
    await addCategoryBtn.click();
    const catDialog = await waitForModalSettled(page);

    await expect(catDialog.locator('#category-name-input')).toBeVisible();
    await catDialog.locator('#category-name-input').fill('Kuliner & Jajan');

    const quickChip1jt = catDialog.locator('button:has-text("+1jt")');
    await quickChip1jt.click();
    await expect(catDialog.locator('#category-budget-input')).toHaveValue('1.000.000');

    const catSavePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/categories') && res.request().method() === 'POST' && res.status() === 200
    );
    await catDialog.locator('button:has-text("Tambah Kategori")').click();
    await catSavePromise;

    await expect(catDialog.getByText('Kategori "Kuliner & Jajan" berhasil ditambahkan.')).toBeVisible();
    await expect(catDialog.getByText('Rp 1.000.000/bln').first()).toBeVisible();

    await closeTopDialog(page, catDialog);

    // =========================================================================
    // Phase 5: Sinking Fund Vault Commitment
    // =========================================================================
    await page.locator('aside button:has-text("Tagihan & Tabungan")').click();

    const addVaultBtn = page.getByRole('button', { name: /Tambah Pos Dana/i });
    await expect(addVaultBtn).toBeVisible();
    await addVaultBtn.click();
    const vaultDialog = await waitForModalSettled(page);

    await expect(vaultDialog.locator('#vault-name')).toBeVisible();
    await vaultDialog.locator('#vault-name').fill('Tagihan Wifi');
    await vaultDialog.locator('[role="radiogroup"][aria-label="Tipe Pos"] button:has-text("Tagihan Tetap")').click();
    await vaultDialog.locator('#target-amount').fill('350000');
    await vaultDialog.locator('#allocated-amount').fill('350000');
    await vaultDialog.locator('#is_locked_toggle').check();

    const vaultSavePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/vaults') && res.request().method() === 'POST' && res.status() === 200
    );
    await vaultDialog.locator('button[type="submit"]:has-text("Simpan Pos")').click();
    await vaultSavePromise;
    await expect(vaultDialog).toBeHidden();

    await expect(page.getByText('Tagihan Wifi')).toBeVisible();

    // =========================================================================
    // Phase 6: Transactions & Financial Invariant Audit
    // =========================================================================
    await page.locator('aside button:has-text("Ringkasan")').click();

    const manualTxBtn = page.getByRole('button', { name: /Catat Manual/i }).first();
    await expect(manualTxBtn).toBeVisible();
    await manualTxBtn.click();
    await waitForModalSettled(page);

    await expect(page.locator('#amount-input')).toBeVisible();
    await page.locator('#amount-input').fill('50000');
    await page.locator('#desc-input').fill('Makan Siang Soto');

    // Link category "Kuliner & Jajan"
    const categoryDropdown = page.locator('#category-select, button[aria-label="Kategori (Opsional)"]').first();
    await selectHeroOption(page, categoryDropdown, /Kuliner & Jajan/i);

    const txSavePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/transactions') && res.request().method() === 'POST' && res.status() === 200
    );
    await page.locator('button:has-text("Simpan Transaksi")').click();
    await txSavePromise;
    await expect(page.locator('#amount-input')).not.toBeVisible();

    // Deterministic runway / operational free cash:
    // Initial liquid (Rp 5.000.000) - Expense (Rp 50.000) - Vault (Rp 350.000) - Liability (Rp 500.000) = Rp 4.100.000
    const freeCashCard = page.locator('div').filter({ hasText: 'SALDO BEBAS PAKAI' }).filter({ hasText: 'Rp 4.100.000' }).first();
    await expect(freeCashCard).toBeVisible();

    // =========================================================================
    // Phase 7: 3-Tab Analytics & URL Reload Persistence
    // =========================================================================
    const chartsCard = page.locator('[data-testid="expense-charts-card"]');
    await expect(chartsCard).toBeVisible();

    // Tab Bulanan
    const monthlyTab = chartsCard.getByRole('tab', { name: /Bulanan/i });
    await monthlyTab.click();
    await expect(page).toHaveURL(/period=monthly/);
    await expect(chartsCard.getByText('Kuliner & Jajan')).toBeVisible();

    // Tab Arus Kas
    const cashflowPromise = page.waitForResponse(
      (res) => res.url().includes('period=cashflow') && res.status() === 200
    );
    const cashflowTab = chartsCard.getByRole('tab', { name: /Arus Kas/i });
    await cashflowTab.click();
    await cashflowPromise;
    await expect(page).toHaveURL(/period=cashflow/);
    await expect(page.locator('[data-testid="cashflow-donut-gauge"]')).toBeVisible();

    // F5 Reload Persistence
    await page.reload();
    await expect(page).toHaveURL(/period=cashflow/);
    await expect(page.locator('[data-testid="cashflow-donut-gauge"]')).toBeVisible();

    // =========================================================================
    // Phase 8: Ledger Audit Trail
    // =========================================================================
    await page.locator('aside button:has-text("Riwayat Transaksi")').click();

    const ledgerTable = page.locator('table');
    await expect(ledgerTable).toBeVisible();
    await expect(ledgerTable.getByText('Makan Siang Soto')).toBeVisible();
    await expect(ledgerTable.getByText('- Rp 50.000')).toBeVisible();

    // =========================================================================
    // Phase 9: Logout & Session Invalidation
    // =========================================================================
    await logoutViaUi(page);
  });
});
