import { expect, test, type Page } from '@playwright/test';
import {
  closeTopDialog,
  createAccountViaUi,
  loginViaUi,
  logoutViaUi,
  parseRupiahText,
  purgeTrackedUsers,
  registerViaUi,
  selectHeroOption,
  waitForModalSettled,
} from './helpers/live-helpers';

async function createExpenseViaUi(
  page: Page,
  opts: { account: RegExp; category: RegExp; amount: string; description: string }
): Promise<void> {
  await page.getByRole('button', { name: /Catat Manual/i }).first().click();
  const txDialog = await waitForModalSettled(page);
  await selectHeroOption(page, txDialog.locator('#account-select'), opts.account);
  await selectHeroOption(page, txDialog.locator('#category-select'), opts.category);
  await txDialog.locator('#amount-input').fill(opts.amount);
  await txDialog.locator('#desc-input').fill(opts.description);

  await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/transactions') &&
        res.request().method() === 'POST' &&
        res.status() === 200
    ),
    txDialog.getByRole('button', { name: 'Simpan Transaksi' }).click(),
  ]);
  await expect(txDialog).toBeHidden();
}

async function readFreeCash(page: Page): Promise<number> {
  const valueLocator = page
    .locator('p:has-text("Siap Digunakan") + div > span')
    .first();
  await expect(valueLocator).toBeVisible();
  const text = (await valueLocator.textContent()) ?? '';
  return parseRupiahText(text);
}

async function expectFreeCashToEqual(page: Page, expected: number): Promise<void> {
  await expect(async () => {
    const actual = await readFreeCash(page);
    expect(actual).toBe(expected);
  }).toPass({ timeout: 15_000 });
}

test.describe.serial('Full-Stack Live E2E Lifecycle Suite', () => {
  const createdEmails: string[] = [];

  test.afterAll(async () => {
    await purgeTrackedUsers(createdEmails);
  });

  test('Landing page, FAQ CSS grid transitions, and reduced-motion ScrollReveal', async ({
    browser,
    page,
  }) => {
    // 1. Reduced Motion context: ScrollReveal sections must start visible immediately (opacity: 1)
    const reducedContext = await browser.newContext({ reducedMotion: 'reduce' });
    const reducedPage = await reducedContext.newPage();
    try {
      await reducedPage.goto('/');
      await expect(reducedPage.locator('section#beranda')).toBeVisible();

      const revealWrappers = reducedPage.locator('main > div');
      const wrapperCount = await revealWrappers.count();
      expect(wrapperCount).toBeGreaterThan(0);

      for (let i = 0; i < wrapperCount; i++) {
        await expect(revealWrappers.nth(i)).toHaveCSS('opacity', '1');
      }
    } finally {
      await reducedContext.close();
    }

    // 2. Standard motion landing check: Hero beacons & FAQ CSS Grid transitions
    await page.goto('/');
    const heroSection = page.locator('section#beranda');
    await expect(heroSection).toBeVisible();

    await expect(
      heroSection.locator('.animate-ping.bg-emerald-400.opacity-40')
    ).toHaveCount(1);
    await expect(page.locator('.animate-pulse')).toHaveCount(0);

    const faqSection = page.locator('#faq');
    await faqSection.scrollIntoViewIfNeeded();
    await expect(faqSection).toBeVisible();

    const faq1Btn = faqSection.getByRole('button', {
      name: /Apakah Rezekify gratis digunakan\?/i,
    });
    await expect(faq1Btn).toBeVisible();
    const faq1Panel = faq1Btn.locator('xpath=following-sibling::div[1]');

    await expect(faq1Panel).toHaveClass(/grid-rows-\[1fr\]/);
    await expect(faq1Panel).toHaveCSS('visibility', 'visible');
    await expect(faq1Panel).toHaveAttribute('aria-hidden', 'false');

    await faq1Btn.click();
    await expect(faq1Panel).toHaveClass(/grid-rows-\[0fr\]/);
    await expect(faq1Panel).toHaveCSS('visibility', 'hidden');
    await expect(faq1Panel).toHaveAttribute('aria-hidden', 'true');

    const faq2Btn = faqSection.getByRole('button', {
      name: /Bagaimana cara menambahkan rekening bank atau e-wallet\?/i,
    });
    const faq2Panel = faq2Btn.locator('xpath=following-sibling::div[1]');
    await faq2Btn.click();
    await expect(faq2Panel).toHaveClass(/grid-rows-\[1fr\]/);
    await expect(faq2Panel).toHaveCSS('visibility', 'visible');
    await expect(faq2Panel).toHaveAttribute('aria-hidden', 'false');
  });

  test('Full authenticated financial, vault, ledger, analytics, settings, and mobile lifecycle', async ({
    page,
  }) => {
    test.setTimeout(150_000);

    const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const userEmail = `e2e_full_${uniqueSuffix}@rezekify.id`;
    const userPassword = 'Password123!';
    const userFullName = 'Full E2E Tester';

    // Track before registering so afterAll still cleans up on partial failure
    createdEmails.push(userEmail);

    // =========================================================================
    // Step A: Auth & Persistence
    // =========================================================================
    await test.step('Step A: Auth registration, logout, and re-login persistence', async () => {
      await page.goto('/register');

      const loginTabBtn = page.getByRole('button', { name: 'Masuk', exact: true });
      const registerTabBtn = page.getByRole('button', { name: 'Daftar Akun' });
      await expect(loginTabBtn).toBeVisible();
      await expect(loginTabBtn).toHaveClass(/text-white/);
      await registerTabBtn.click();
      await expect(registerTabBtn).toHaveClass(/text-white/);
      await expect(registerTabBtn.locator('div.bg-teal-600')).toBeVisible();
      await expect(page.locator('#auth-fullname')).toBeVisible();

      await registerViaUi(page, {
        fullName: userFullName,
        email: userEmail,
        password: userPassword,
      });
      await expect(page).toHaveURL(/\/dashboard/);

      await logoutViaUi(page);
      await loginViaUi(page, {
        email: userEmail,
        password: userPassword,
      });
      await expect(page).toHaveURL(/\/dashboard/);
    });

    // =========================================================================
    // Step B: Accounts & Liability
    // =========================================================================
    await test.step('Step B: Create BANK, EWALLET, and LIABILITY accounts and verify debt badge', async () => {
      const createFirstBtn = page.getByRole('button', {
        name: /Tambah Rekening Pertama/i,
      });
      await expect(createFirstBtn).toBeVisible();
      await createAccountViaUi(page, {
        triggerLocator: createFirstBtn,
        name: 'Bank Utama',
        typeLabel: 'Bank',
        initialBalance: '2000000',
      });

      const capsuleStrip = page.locator('[data-testid="account-capsule-strip"]');
      await expect(capsuleStrip).toBeVisible();

      // 2. EWALLET account
      await createAccountViaUi(page, {
        triggerLocator: capsuleStrip.getByRole('button', { name: /Tambah Rekening/i }),
        name: 'Dompet EWallet',
        typeLabel: 'E-Wallet',
        initialBalance: '500000',
      });

      // 3. LIABILITY account
      await createAccountViaUi(page, {
        triggerLocator: capsuleStrip.getByRole('button', { name: /Tambah Rekening/i }),
        name: 'Kartu Kredit',
        typeLabel: 'PayLater / Kredit',
        initialBalance: '300000',
      });

      await expect(capsuleStrip.getByText('Bank Utama:')).toBeVisible();
      await expect(capsuleStrip.getByText('Dompet EWallet:')).toBeVisible();
      await expect(capsuleStrip.getByText('Kartu Kredit:')).toBeVisible();
      await expect(page.locator('[data-testid="liability-debt-badge"]')).toBeVisible();

      const payDebtBtn = capsuleStrip.locator('button[aria-label="Lunasi tagihan Kartu Kredit"]');
      await expect(payDebtBtn).toBeVisible();
      await payDebtBtn.click();
      const manualDialog = await waitForModalSettled(page);
      await expect(manualDialog.locator('#amount-input')).toBeVisible();
      await manualDialog.getByRole('button', { name: 'Batal' }).click();
      await expect(manualDialog).toBeHidden();
    });

    // =========================================================================
    // Step C: Categories Budget CRUD
    // =========================================================================
    await test.step('Step C: Categories budget create, edit, and delete lifecycle', async () => {
      await page.locator('aside button:has-text("Riwayat Transaksi")').click();

      const addCategoryBtn = page.getByRole('button', { name: 'Kelola Kategori' });
      await expect(addCategoryBtn).toBeVisible();
      await addCategoryBtn.click();
      const catDialog = await waitForModalSettled(page);

      // Seed user-owned primary expense category used later in Step E & Analytics
      await catDialog.locator('#category-name-input').fill('Kuliner & Jajan');
      await catDialog.locator('button:has-text("+1jt")').click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/categories') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        catDialog.getByRole('button', { name: 'Tambah Kategori' }).click(),
      ]);
      await expect(
        catDialog.locator('[data-testid="category-item-name"]:has-text("Kuliner & Jajan")')
      ).toBeVisible();

      // Secondary category CRUD: Create -> Edit -> Delete
      await catDialog.locator('#category-name-input').fill('Hiburan E2E');
      await catDialog.locator('button:has-text("+1jt")').click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/categories') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        catDialog.getByRole('button', { name: 'Tambah Kategori' }).click(),
      ]);
      await expect(
        catDialog.locator('[data-testid="category-item-name"]:has-text("Hiburan E2E")')
      ).toBeVisible();

      await catDialog.locator('button[aria-label="Ubah Hiburan E2E"]').click();
      await catDialog.locator('#category-name-input').fill('Hiburan Updated');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/categories/') &&
            ['PUT', 'PATCH'].includes(res.request().method()) &&
            res.status() === 200
        ),
        catDialog.getByRole('button', { name: 'Perbarui Kategori' }).click(),
      ]);
      await expect(
        catDialog.locator('[data-testid="category-item-name"]:has-text("Hiburan Updated")')
      ).toBeVisible();

      await catDialog.locator('button[aria-label="Hapus Hiburan Updated"]').click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/categories/') &&
            res.request().method() === 'DELETE' &&
            res.status() === 200
        ),
        catDialog.getByRole('button', { name: 'Hapus Kategori' }).click(),
      ]);
      await expect(
        catDialog.locator('[data-testid="category-item-name"]:has-text("Hiburan Updated")')
      ).toHaveCount(0);

      await closeTopDialog(page, catDialog);
    });

    // =========================================================================
    // Step D: Vaults Full Lifecycle
    // =========================================================================
    await test.step('Step D: Vaults create, lock/unlock, edit, deposit, pay bill, delete, and reload persistence', async () => {
      await page.locator('aside button:has-text("Tagihan & Tabungan")').click();

      // 1. Create SAVINGS vault (unlocked)
      await page.getByRole('button', { name: 'Tambah Pos Dana' }).click();
      let vaultDialog = await waitForModalSettled(page);
      await vaultDialog.locator('#vault-name').fill('Dana Darurat E2E');
      await vaultDialog
        .locator('[role="radiogroup"][aria-label="Tipe Pos"] button:has-text("Tabungan")')
        .click();
      await vaultDialog.locator('#target-amount').fill('1000000');
      await vaultDialog.locator('#allocated-amount').fill('100000');
      await expect(vaultDialog.locator('#is_locked_toggle')).not.toBeChecked();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        vaultDialog.locator('button[type="submit"]:has-text("Simpan Pos")').click(),
      ]);
      await expect(vaultDialog).toBeHidden();

      const savingsCard = page
        .locator('[data-testid^="vault-card-"]')
        .filter({ hasText: 'Dana Darurat E2E' })
        .first();
      await expect(savingsCard).toBeVisible();

      // Toggle lock -> verify Terkunci & Buka kunci pos dana -> toggle unlock back
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults/') &&
            res.url().includes('/toggle-lock') &&
            res.status() === 200
        ),
        savingsCard.locator('button[aria-label="Kunci pos dana"]').click(),
      ]);
      await expect(savingsCard.getByText('Terkunci')).toBeVisible();
      await expect(savingsCard.locator('button[aria-label="Buka kunci pos dana"]')).toBeVisible();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults/') &&
            res.url().includes('/toggle-lock') &&
            res.status() === 200
        ),
        savingsCard.locator('button[aria-label="Buka kunci pos dana"]').click(),
      ]);
      await expect(savingsCard.locator('button[aria-label="Kunci pos dana"]')).toBeVisible();

      // Edit vault name -> Dana Darurat Revised
      await savingsCard.locator('button[aria-label="Ubah pos dana"]').click();
      vaultDialog = await waitForModalSettled(page);
      await vaultDialog.locator('#vault-name').fill('Dana Darurat Revised');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults/') &&
            ['PUT', 'PATCH'].includes(res.request().method()) &&
            res.status() === 200
        ),
        vaultDialog.locator('button[type="submit"]:has-text("Simpan Perubahan")').click(),
      ]);
      await expect(vaultDialog).toBeHidden();

      const revisedSavingsCard = page
        .locator('[data-testid^="vault-card-"]')
        .filter({ hasText: 'Dana Darurat Revised' })
        .first();
      await expect(revisedSavingsCard).toBeVisible();

      // Deposit 50,000 into Dana Darurat Revised -> 150.000
      await revisedSavingsCard.locator('[data-testid="vault-deposit-btn"]').click();
      const depositDialog = await waitForModalSettled(page);
      await depositDialog.locator('#deposit-amount-input').fill('50000');
      await selectHeroOption(
        page,
        depositDialog.locator('#source-account-select'),
        /Bank Utama/i
      );
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults/') &&
            res.url().includes('/deposit') &&
            res.status() === 200
        ),
        depositDialog.locator('button[type="submit"]:has-text("Simpan Alokasi")').click(),
      ]);
      await expect(depositDialog).toBeHidden();
      await expect(revisedSavingsCard.getByText('Rp 150.000')).toBeVisible();

      // 2. Create FIXED_BILL vault (Listrik Kos Bulanan) due today
      const todayIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000)
        .toISOString()
        .slice(0, 10);

      await page.getByRole('button', { name: 'Tambah Pos Dana' }).click();
      vaultDialog = await waitForModalSettled(page);
      await vaultDialog.locator('#vault-name').fill('Listrik Kos Bulanan');
      await vaultDialog
        .locator('[role="radiogroup"][aria-label="Tipe Pos"] button:has-text("Tagihan Tetap")')
        .click();
      await vaultDialog.locator('#target-amount').fill('150000');
      await vaultDialog.locator('#allocated-amount').fill('0');
      await vaultDialog.locator('#target-date').fill(todayIso);
      await expect(vaultDialog.locator('#is_locked_toggle')).not.toBeChecked();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        vaultDialog.locator('button[type="submit"]:has-text("Simpan Pos")').click(),
      ]);
      await expect(vaultDialog).toBeHidden();

      const billCard = page
        .locator('[data-testid^="vault-card-"]')
        .filter({ hasText: 'Listrik Kos Bulanan' })
        .first();
      await expect(billCard).toBeVisible();

      // Pay fixed bill via PayBillModal
      await billCard.locator('[data-testid="vault-pay-bill-btn"]').click();
      const payBillDialog = await waitForModalSettled(page);
      await selectHeroOption(
        page,
        payBillDialog.locator('#pay-bill-account-select'),
        /Bank Utama/i
      );
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults/') &&
            res.url().includes('/pay-bill') &&
            res.status() === 200
        ),
        payBillDialog
          .locator('button[type="submit"]:has-text("Konfirmasi & Bayar Tagihan")')
          .click(),
      ]);
      await expect(payBillDialog).toBeHidden();

      // 3. Create temporary unlocked SAVINGS vault and delete it
      await page.getByRole('button', { name: 'Tambah Pos Dana' }).click();
      vaultDialog = await waitForModalSettled(page);
      await vaultDialog.locator('#vault-name').fill('Pos Hapus E2E');
      await vaultDialog
        .locator('[role="radiogroup"][aria-label="Tipe Pos"] button:has-text("Tabungan")')
        .click();
      await vaultDialog.locator('#target-amount').fill('100000');
      await vaultDialog.locator('#allocated-amount').fill('0');
      await expect(vaultDialog.locator('#is_locked_toggle')).not.toBeChecked();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        vaultDialog.locator('button[type="submit"]:has-text("Simpan Pos")').click(),
      ]);
      await expect(vaultDialog).toBeHidden();

      const tempDeleteCard = page
        .locator('[data-testid^="vault-card-"]')
        .filter({ hasText: 'Pos Hapus E2E' })
        .first();
      await expect(tempDeleteCard).toBeVisible();

      await tempDeleteCard.locator('button[aria-label="Hapus pos dana"]').click();
      const deleteConfirmDialog = await waitForModalSettled(page);
      await expect(deleteConfirmDialog.getByText('Konfirmasi Hapus Pos Dana')).toBeVisible();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/vaults/') &&
            res.request().method() === 'DELETE' &&
            res.status() === 200
        ),
        deleteConfirmDialog.getByRole('button', { name: 'Hapus Pos Dana' }).click(),
      ]);
      await expect(deleteConfirmDialog).toBeHidden();
      await expect(
        page.locator('[data-testid^="vault-card-"]').filter({ hasText: 'Pos Hapus E2E' })
      ).toHaveCount(0);

      // Reload & verify vault persistence
      await page.reload();
      await expect(page.locator('aside button:has-text("Tagihan & Tabungan")')).toBeVisible();
      await page.locator('aside button:has-text("Tagihan & Tabungan")').click();

      const persistedCard = page
        .locator('[data-testid^="vault-card-"]')
        .filter({ hasText: 'Dana Darurat Revised' })
        .first();
      await expect(persistedCard).toBeVisible();
      await expect(persistedCard.getByText('Rp 150.000')).toBeVisible();
      await expect(
        page.locator('[data-testid^="vault-card-"]').filter({ hasText: 'Pos Hapus E2E' })
      ).toHaveCount(0);
    });

    // =========================================================================
    // Step E: Transactions Lifecycle, Edit Reconciliation, Filters & Delete Reversal
    // =========================================================================
    await test.step('Step E: Expense, income, transfer, search, edit reconciliation, filters, and deterministic delete reversal', async () => {
      await page.locator('aside button:has-text("Ringkasan")').click();
      const freeCashBeforeAllTx = await readFreeCash(page);

      // 1. Expense (75,000 - Kopi Pagi E2E)
      await createExpenseViaUi(page, {
        account: /Bank Utama/i,
        category: /Kuliner & Jajan/i,
        amount: '75000',
        description: 'Kopi Pagi E2E',
      });
      await expectFreeCashToEqual(page, freeCashBeforeAllTx - 75_000);

      // 2. Income (500,000 - Bonus Freelance E2E)
      await page.getByRole('button', { name: /Catat Manual/i }).first().click();
      let txDialog = await waitForModalSettled(page);

      const incomeRadio = txDialog.getByRole('radio', { name: 'Pemasukan' });
      await incomeRadio.click();
      await expect(incomeRadio.locator('[data-testid="manual-tx-type-pill"]')).toBeVisible();

      await selectHeroOption(page, txDialog.locator('#account-select'), /Bank Utama/i);
      await txDialog.locator('#amount-input').fill('500000');
      await txDialog.locator('#desc-input').fill('Bonus Freelance E2E');

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        txDialog.getByRole('button', { name: 'Simpan Transaksi' }).click(),
      ]);
      await expect(txDialog).toBeHidden();
      await expectFreeCashToEqual(page, freeCashBeforeAllTx - 75_000 + 500_000);

      // 3. Transfer (100,000 - Bank Utama -> Dompet EWallet) - free cash stays conserved
      await page.getByRole('button', { name: /Catat Manual/i }).first().click();
      txDialog = await waitForModalSettled(page);

      const transferRadio = txDialog.getByRole('radio', { name: 'Transfer' });
      await transferRadio.click();
      await expect(transferRadio.locator('[data-testid="manual-tx-type-pill"]')).toBeVisible();

      await selectHeroOption(page, txDialog.locator('#from-account-select'), /Bank Utama/i);
      await selectHeroOption(page, txDialog.locator('#to-account-select'), /Dompet EWallet/i);
      await txDialog.locator('#amount-input').fill('100000');
      await txDialog.locator('#desc-input').fill('Topup Wallet E2E');

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/dashboard/summary') &&
            res.request().method() === 'GET' &&
            res.status() === 200
        ),
        txDialog.getByRole('button', { name: 'Simpan Transaksi' }).click(),
      ]);
      await expect(txDialog).toBeHidden();
      await expectFreeCashToEqual(page, freeCashBeforeAllTx - 75_000 + 500_000);

      // 4. Ledger search, edit reconciliation, filter checks, and deterministic delete reversal
      await page.locator('aside button:has-text("Riwayat Transaksi")').click();

      const searchInput = page.locator('input[aria-label="Cari transaksi"]');
      await expect(searchInput).toBeVisible();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            res.url().includes('search=Kopi') &&
            res.status() === 200
        ),
        searchInput.fill('Kopi Pagi E2E'),
      ]);

      const kopiRow = page.locator('table tbody tr').filter({ hasText: 'Kopi Pagi E2E' }).first();
      await expect(kopiRow).toBeVisible();

      // Edit Kopi Pagi E2E -> 125000, Kopi Roti E2E
      await kopiRow.locator('button[aria-label="Ubah transaksi"]').click();
      const editTxDialog = await waitForModalSettled(page);
      await editTxDialog.locator('#amount-input').fill('125000');
      await editTxDialog.locator('#desc-input').fill('Kopi Roti E2E');

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions/') &&
            ['PUT', 'PATCH'].includes(res.request().method()) &&
            res.status() === 200
        ),
        editTxDialog.getByRole('button', { name: 'Simpan Perubahan' }).click(),
      ]);
      await expect(editTxDialog).toBeHidden();

      // Clear search to view updated Kopi Roti E2E row
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            !res.url().includes('search=') &&
            res.status() === 200
        ),
        page.locator('button[aria-label="Hapus pencarian"]').click(),
      ]);

      const updatedKopiRow = page
        .locator('table tbody tr')
        .filter({ hasText: 'Kopi Roti E2E' })
        .first();
      await expect(updatedKopiRow).toBeVisible();
      await expect(updatedKopiRow.getByText('- Rp 125.000')).toBeVisible();

      // Filter account -> Dompet EWallet -> reset Semua Rekening
      const filterAccountSelect = page.locator('[data-testid="filter-account-select"]');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            res.url().includes('account_id=') &&
            res.status() === 200
        ),
        selectHeroOption(page, filterAccountSelect, /Dompet EWallet/i),
      ]);
      await expect(
        page.locator('table tbody tr').filter({ hasText: 'Topup Wallet E2E' }).first()
      ).toBeVisible();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            !res.url().includes('account_id=') &&
            res.status() === 200
        ),
        selectHeroOption(page, filterAccountSelect, /Semua Rekening/i),
      ]);

      // Filter category -> Kuliner & Jajan -> reset Semua Kategori
      const filterCategorySelect = page.locator('[data-testid="filter-category-select"]');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            res.url().includes('category_id=') &&
            res.status() === 200
        ),
        selectHeroOption(page, filterCategorySelect, /Kuliner & Jajan/i),
      ]);
      await expect(
        page.locator('table tbody tr').filter({ hasText: 'Kopi Roti E2E' }).first()
      ).toBeVisible();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            !res.url().includes('category_id=') &&
            res.status() === 200
        ),
        selectHeroOption(page, filterCategorySelect, /Semua Kategori/i),
      ]);

      // Date filter: Hari Ini -> Semua
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            res.url().includes('start_date=') &&
            res.status() === 200
        ),
        page.getByRole('button', { name: 'Hari Ini', exact: true }).click(),
      ]);
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions') &&
            !res.url().includes('start_date=') &&
            res.status() === 200
        ),
        page.getByRole('button', { name: 'Semua', exact: true }).click(),
      ]);

      // Delete Kopi Roti E2E -> deterministic reversal (+125,000 back)
      const rowToDelete = page
        .locator('table tbody tr')
        .filter({ hasText: 'Kopi Roti E2E' })
        .first();
      await expect(rowToDelete).toBeVisible();
      await rowToDelete.locator('button[aria-label="Hapus transaksi"]').click();

      const deleteTxDialog = await waitForModalSettled(page);
      await expect(deleteTxDialog.getByText('Konfirmasi Hapus Transaksi')).toBeVisible();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/transactions/') &&
            res.request().method() === 'DELETE' &&
            res.status() === 200
        ),
        deleteTxDialog.getByRole('button', { name: 'Hapus Transaksi' }).click(),
      ]);
      await expect(deleteTxDialog).toBeHidden();
      await expect(
        page.locator('table tbody tr').filter({ hasText: 'Kopi Roti E2E' })
      ).toHaveCount(0);

      // Verify free cash deterministically equals initial + 500,000 income
      await page.locator('aside button:has-text("Ringkasan")').click();
      await expectFreeCashToEqual(page, freeCashBeforeAllTx + 500_000);

      // Log an explicit categorized expense for Step F Bulanan analytics (independent of pay_bill_vault fallback)
      await createExpenseViaUi(page, {
        account: /Bank Utama/i,
        category: /Kuliner & Jajan/i,
        amount: '25000',
        description: 'Kopi Sore E2E',
      });
      await expectFreeCashToEqual(page, freeCashBeforeAllTx + 500_000 - 25_000);
    });

    // =========================================================================
    // Step F: What-If Simulation, Sticky Header, Living SVG Beacon & Analytics Reload
    // =========================================================================
    await test.step('Step F: What-if simulation, sticky header, SVG beacon, and analytics reload persistence', async () => {
      await page.getByRole('button', { name: 'Simulasi Belanja' }).click();
      const simPanel = page.locator('#runway-simulation-panel');
      await expect(simPanel).toBeVisible();

      const projectedCard = page.locator('[data-testid="projected-card"]');
      const initialProjectedText = (await projectedCard.textContent()) ?? '';

      await simPanel.locator('button[aria-label="Tambah 100 ribu rupiah"]').click();
      await expect(simPanel.locator('#simulation-nominal-input')).toHaveValue('100.000');
      await expect(projectedCard).not.toHaveText(initialProjectedText);

      await simPanel.getByRole('button', { name: 'Reset' }).click();
      await expect(simPanel.locator('#simulation-nominal-input')).toHaveValue('');

      await page.getByRole('button', { name: 'Tutup Simulasi' }).click();
      await expect(simPanel).toBeHidden();

      // Sticky header check at scrollY = 350
      await page.evaluate(() => window.scrollTo({ top: 350, behavior: 'instant' }));
      const scrollState = await page.evaluate(() => {
        const header = document.querySelector('header.sticky');
        return {
          scrollY: window.scrollY,
          stickyTop: header ? header.getBoundingClientRect().top : -999,
        };
      });
      expect(scrollState.scrollY).toBeGreaterThanOrEqual(300);
      expect(Math.abs(scrollState.stickyTop)).toBeLessThanOrEqual(1);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));

      // Living SVG Beacon check on Harian chart node 6
      const chartsCard = page.locator('[data-testid="expense-charts-card"]');
      await expect(chartsCard).toBeVisible();
      const chartNode6 = chartsCard.locator('[data-testid="chart-node-6"]');
      await chartNode6.scrollIntoViewIfNeeded();
      await expect(chartNode6).toBeVisible();
      await chartNode6.hover();

      const beacon = chartsCard.locator('[data-testid="living-chart-beacon"]');
      await expect(beacon).toBeVisible();
      const pingStyle = await beacon.locator('.animate-ping').evaluate((el) => {
        const cs = window.getComputedStyle(el);
        return {
          transformBox: cs.transformBox,
          transformOrigin: cs.transformOrigin,
        };
      });
      expect(pingStyle.transformBox).toBe('fill-box');
      expect(pingStyle.transformOrigin).not.toBe('0px 0px');

      // Switch Analytics tabs: Harian -> Bulanan -> Arus Kas + Reload persistence
      const [monthlyRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/analytics/spending-breakdown') &&
            res.url().includes('period=monthly') &&
            res.status() === 200
        ),
        chartsCard.getByRole('tab', { name: /Bulanan/i }).click(),
      ]);
      const monthlyPayload = (await monthlyRes.json()) as {
        items: Array<{ category_name: string; amount: number | string }>;
      };
      const kulinerBucket = monthlyPayload.items.find(
        (item) => item.category_name === 'Kuliner & Jajan'
      );
      expect(Number(kulinerBucket?.amount ?? 0)).toBeGreaterThanOrEqual(25_000);
      await expect(page).toHaveURL(/period=monthly/);
      await expect(chartsCard.getByText('Kuliner & Jajan')).toBeVisible();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/analytics/spending-breakdown') &&
            res.url().includes('period=cashflow') &&
            res.status() === 200
        ),
        chartsCard.getByRole('tab', { name: /Arus Kas/i }).click(),
      ]);
      await expect(page).toHaveURL(/period=cashflow/);
      await expect(page.locator('[data-testid="cashflow-donut-gauge"]')).toBeVisible();

      await page.reload();
      await expect(page).toHaveURL(/period=cashflow/);
      await expect(page.locator('[data-testid="cashflow-donut-gauge"]')).toBeVisible();
    });

    // =========================================================================
    // Step G: Settings (Cycle, Telegram OTP, BYOK empty:hidden Guard) & AI Copilot
    // =========================================================================
    await test.step('Step G: Settings cycle persistence, Telegram pairing OTP, BYOK empty:hidden, and AI Copilot', async () => {
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/settings') &&
            res.request().method() === 'GET' &&
            res.status() === 200
        ),
        page.locator('aside button:has-text("Pengaturan")').click(),
      ]);
      let settingsDialog = await waitForModalSettled(page);

      // 1. Cycle & Threshold persistence across reload
      await settingsDialog.getByRole('button', { name: /Siklus & Batas Waspada/i }).click();
      await settingsDialog.locator('#monthly-cycle-day-input').fill('25');
      await settingsDialog.locator('#safe-runway-threshold-input').fill('45000');

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/settings/profile') &&
            ['PUT', 'PATCH'].includes(res.request().method()) &&
            res.status() === 200
        ),
        settingsDialog.getByRole('button', { name: 'Simpan Preferensi Siklus' }).click(),
      ]);
      await expect(
        settingsDialog.getByText('Preferensi siklus dan Batas Minimum Waspada berhasil disimpan.')
      ).toBeVisible();
      await closeTopDialog(page, settingsDialog);

      await page.reload();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/settings') &&
            res.request().method() === 'GET' &&
            res.status() === 200
        ),
        page.locator('aside button:has-text("Pengaturan")').click(),
      ]);
      settingsDialog = await waitForModalSettled(page);
      await settingsDialog.getByRole('button', { name: /Siklus & Batas Waspada/i }).click();
      await expect(settingsDialog.locator('#monthly-cycle-day-input')).toHaveValue('25');
      await expect(settingsDialog.locator('#safe-runway-threshold-input')).toHaveValue(
        /^45000(\.0+)?$/
      );

      // 2. Telegram OTP pairing code from live backend
      await settingsDialog.getByRole('button', { name: /Integrasi Telegram/i }).click();
      const [pairingRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/auth/telegram-pairing-code') &&
            res.request().method() === 'POST' &&
            res.status() === 200
        ),
        settingsDialog.getByRole('button', { name: 'Dapatkan Kode Pairing Baru' }).click(),
      ]);
      expect(pairingRes.ok()).toBe(true);

      const telegramLink = settingsDialog.locator('a:has-text("Buka Telegram Sekarang (1-Klik)")');
      await expect(telegramLink).toBeVisible();
      const pairingCodeEl = settingsDialog
        .locator('button[aria-label="Salin kode pairing"]')
        .locator('xpath=preceding-sibling::span[1]');
      const pairingCode = ((await pairingCodeEl.textContent()) ?? '').trim();
      expect(pairingCode.length).toBeGreaterThanOrEqual(6);

      // 3. Kunci API Pribadi empty:hidden guard & Model Bawaan Platform save
      await settingsDialog.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i }).click();
      await settingsDialog.getByRole('button', { name: /Kunci API Pribadi/i }).click();

      if (!(await settingsDialog.locator('#profile-name-input').isVisible())) {
        await settingsDialog.getByRole('button', { name: /Tambah Profil/i }).click();
      }
      await settingsDialog.locator('#profile-name-input').fill('OpenAI E2E');
      await settingsDialog.locator('#base-url-input').fill('https://api.openai.com/v1');

      await settingsDialog.locator('#model-input').fill('gpt-4o-mini');
      await settingsDialog.getByRole('button', { name: 'Tambah Model' }).click();
      const removeModelBtn = settingsDialog.locator('button[aria-label="Hapus model gpt-4o-mini"]');
      await expect(removeModelBtn).toBeVisible();

      await settingsDialog.locator('#key-label-input').fill('Key Utama');
      await settingsDialog.locator('#api-key-input').fill('sk-test-e2e-1234');
      await settingsDialog.getByRole('button', { name: 'Tambah Kunci' }).click();
      const removeKeyBtn = settingsDialog.locator('button[aria-label="Hapus Key Utama"]');
      await expect(removeKeyBtn).toBeVisible();

      const emptyHiddenLists = settingsDialog.locator('div[class*="empty:hidden"]');
      await expect(emptyHiddenLists).toHaveCount(2);

      await removeModelBtn.click();
      await expect(emptyHiddenLists.nth(0)).toBeHidden();

      await removeKeyBtn.click();
      await settingsDialog.getByRole('button', { name: 'Ya, Hapus Kunci' }).click();
      await expect(emptyHiddenLists.nth(1)).toBeHidden();

      await settingsDialog.getByRole('button', { name: /Model Bawaan Platform/i }).click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes('/api/v1/settings/ai') &&
            ['PUT', 'PATCH'].includes(res.request().method()) &&
            res.status() === 200
        ),
        settingsDialog.getByRole('button', { name: 'Simpan Pengaturan' }).click(),
      ]);
      await expect(settingsDialog.getByText('Pengaturan AI berhasil disimpan.')).toBeVisible();
      await closeTopDialog(page, settingsDialog);

      // 4. Asisten AI telemetry & omni-input
      await page.locator('aside button:has-text("Asisten AI")').click();
      await expect(page.locator('[data-testid="chat-omni-input-container"]')).toBeVisible();
      await expect(page.getByText('Saldo Bebas Pakai', { exact: true })).toBeVisible();
      await expect(page.getByText('Batas Aman Harian', { exact: true })).toBeVisible();
      await expect(page.getByText('Sisa Siklus', { exact: true })).toBeVisible();
    });

    // =========================================================================
    // Step H: Mobile Responsive 390x844 Check
    // =========================================================================
    await test.step('Step H: Mobile BottomDock touch targets, zero pulse, and overflow checks', async () => {
      await page.setViewportSize({ width: 390, height: 844 });

      const bottomDock = page.locator('nav[aria-label="Navigasi Bawah"]');
      await expect(bottomDock).toBeVisible();
      await expect(bottomDock.locator('.animate-pulse')).toHaveCount(0);

      const dockLabels = [
        'Ringkasan',
        'Riwayat Transaksi',
        'Asisten AI',
        'Pos Dana: Tagihan & Tabungan',
        'Pengaturan',
      ];
      for (const label of dockLabels) {
        const btn = bottomDock.locator(`button[aria-label="${label}"]`);
        await expect(btn).toBeVisible();
        const box = await btn.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }

      const assertNoHorizontalOverflow = async () => {
        const noOverflow = await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
        );
        expect(noOverflow).toBe(true);
      };

      await bottomDock.locator('button[aria-label="Ringkasan"]').click();
      await expect(page.getByText('SALDO BEBAS PAKAI')).toBeVisible();
      await assertNoHorizontalOverflow();

      await bottomDock.locator('button[aria-label="Riwayat Transaksi"]').click();
      await expect(page.getByRole('heading', { name: 'Riwayat Transaksi' })).toBeVisible();
      await assertNoHorizontalOverflow();

      await bottomDock.locator('button[aria-label="Pos Dana: Tagihan & Tabungan"]').click();
      await expect(page.getByRole('heading', { name: 'Tagihan & Tabungan' })).toBeVisible();
      await assertNoHorizontalOverflow();

      await bottomDock.locator('button[aria-label="Ringkasan"]').click();
      await expect(page.getByText('SALDO BEBAS PAKAI')).toBeVisible();
      await assertNoHorizontalOverflow();
    });
  });
});
