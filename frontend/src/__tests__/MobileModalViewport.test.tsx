import type { ReactElement } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeroUIWrapper } from '../components/HeroUIWrapper';
import { AccountModal } from '../components/AccountModal';
import { DiscoverModelsModal } from '../components/admin/DiscoverModelsModal';
import { ProviderModal } from '../components/admin/ProviderModal';
import { CategoryManagerModal } from '../components/CategoryManagerModal';
import { DepositVaultModal } from '../components/DepositVaultModal';
import { LumpSumAllocationModal } from '../components/LumpSumAllocationModal';
import { ManualTransactionModal } from '../components/ManualTransactionModal';
import { PayBillModal } from '../components/PayBillModal';
import { ProfileModal } from '../components/ProfileModal';
import { SettingsModal } from '../components/SettingsModal';
import { SimulatePurchaseModal } from '../components/SimulatePurchaseModal';
import { TransactionsTable } from '../components/TransactionsTable';
import { VaultModal } from '../components/VaultModal';
import { VaultsView } from '../components/VaultsView';
import { useVisualViewport } from '../hooks/useVisualViewport';
import { APP_MODAL_PROPS, mergeModalClassNames } from '../utils/modal';
import * as apiClient from '../services/apiClient';
import * as adminApi from '../services/adminApi';
import { Account, SharedProviderResponse, Transaction, User, Vault } from '../types/api';

type MockVisualViewport = EventTarget & {
  height: number;
  offsetTop: number;
  width: number;
  offsetLeft: number;
  pageLeft: number;
  pageTop: number;
  scale: number;
};

function createMockVisualViewport(height: number, offsetTop = 0): MockVisualViewport {
  const target = new EventTarget() as MockVisualViewport;
  target.height = height;
  target.offsetTop = offsetTop;
  target.width = 375;
  target.offsetLeft = 0;
  target.pageLeft = 0;
  target.pageTop = 0;
  target.scale = 1;
  return target;
}

describe('MobileModalViewport', () => {
  const originalVisualViewportDescriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const originalInnerHeightDescriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight');

  const mockUser: User = {
    id: 'user-1',
    email: 'user@rezekify.local',
    full_name: 'Pengguna Rezekify',
    telegram_chat_id: null,
  };

  const mockAccount: Account = {
    id: 'acc-1',
    name: 'BCA Utama',
    account_type: 'BANK',
    current_balance: 5000000,
    is_active: true,
  };

  const mockSavingsVault: Vault = {
    id: 'vault-1',
    name: 'Dana Darurat',
    vault_type: 'SAVINGS',
    target_amount: 10000000,
    allocated_amount: 2500000,
    target_date: null,
    is_locked: false,
  };

  const mockBillVault: Vault = {
    id: 'vault-2',
    name: 'Listrik Bulanan',
    vault_type: 'FIXED_BILL',
    target_amount: 500000,
    allocated_amount: 500000,
    target_date: '2026-12-25',
    is_locked: false,
  };

  const mockTransaction: Transaction = {
    id: 'tx-1',
    description: 'Makan Siang',
    source_channel: 'WEB',
    transaction_date: '2026-12-01T12:00:00Z',
    amount: 45000,
    type: 'EXPENSE',
    account_name: 'BCA Utama',
    category_name: 'Konsumsi',
  };

  const mockProvider: SharedProviderResponse = {
    id: 'prov-1',
    name: 'OpenRouter',
    protocol: 'OPENAI',
    base_url: 'https://openrouter.ai/api/v1',
    priority: 10,
    is_enabled: true,
    created_at: '2026-12-10T01:00:00Z',
    updated_at: '2026-12-10T01:00:00Z',
    keys: [],
    models: [],
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    document.documentElement.style.removeProperty('--vvh');
    document.documentElement.style.removeProperty('--vvt');

    vi.spyOn(adminApi, 'discoverProviderModels').mockResolvedValue({
      provider_id: 'prov-1',
      protocol: 'OPENAI',
      pricing_available: true,
      models: [],
    });

    vi.spyOn(apiClient, 'getSettings').mockResolvedValue({
      telegram: { is_connected: false, telegram_chat_id: null, bot_username: 'RezekifyBot' },
      ai: {
        is_custom_ai_enabled: false,
        provider: 'SYSTEM',
        protocol: null,
        base_url: null,
        model: 'gemini-2.5-flash',
        has_api_key: false,
        key_hint: null,
      },
      profile: {
        id: 'user-1',
        email: 'user@rezekify.local',
        full_name: 'Pengguna Rezekify',
        monthly_cycle_day: 1,
        safe_runway_threshold: 30000,
      },
    });
  });

  afterEach(() => {
    if (originalVisualViewportDescriptor) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewportDescriptor);
    } else {
      delete (window as unknown as { visualViewport?: VisualViewport }).visualViewport;
    }

    if (originalInnerHeightDescriptor) {
      Object.defineProperty(window, 'innerHeight', originalInnerHeightDescriptor);
    }

    document.documentElement.style.removeProperty('--vvh');
    document.documentElement.style.removeProperty('--vvt');
  });

  describe('useVisualViewport', () => {
    it('gracefully falls back when window.visualViewport is missing', () => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 812 });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined });

      const { result } = renderHook(() => useVisualViewport(true));

      expect(result.current).toEqual({
        height: 812,
        offsetTop: 0,
        isKeyboardOpen: false,
      });
    });

    it('updates --vvh, --vvt, and isKeyboardOpen on resize and scroll, and cleans up on unmount', () => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
      const mockVV = createMockVisualViewport(844, 0);
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: mockVV });

      const { result, unmount } = renderHook(() => useVisualViewport(true));

      expect(result.current).toEqual({ height: 844, offsetTop: 0, isKeyboardOpen: false });
      expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('844px');
      expect(document.documentElement.style.getPropertyValue('--vvt')).toBe('0px');

      act(() => {
        mockVV.height = 500;
        mockVV.dispatchEvent(new Event('resize'));
      });

      expect(result.current).toEqual({ height: 500, offsetTop: 0, isKeyboardOpen: true });
      expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('500px');

      act(() => {
        mockVV.offsetTop = 28;
        mockVV.dispatchEvent(new Event('scroll'));
      });

      expect(result.current).toEqual({ height: 500, offsetTop: 28, isKeyboardOpen: true });
      expect(document.documentElement.style.getPropertyValue('--vvt')).toBe('28px');

      // Below keyboard threshold (>120px delta required)
      act(() => {
        mockVV.height = 740;
        mockVV.dispatchEvent(new Event('resize'));
      });

      expect(result.current.isKeyboardOpen).toBe(false);

      unmount();
      expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('');
      expect(document.documentElement.style.getPropertyValue('--vvt')).toBe('');
    });

    it('detects keyboard in resizes-content mode where innerHeight shrinks with the visual viewport', () => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
      const mockVV = createMockVisualViewport(844, 0);
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: mockVV });

      const { result } = renderHook(() => useVisualViewport(true));
      expect(result.current.isKeyboardOpen).toBe(false);

      // resizes-content: layout viewport shrinks together with visual viewport,
      // so innerHeight - vv.height stays ~0 even though the keyboard is open.
      act(() => {
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });
        mockVV.height = 500;
        mockVV.dispatchEvent(new Event('resize'));
      });

      expect(result.current).toEqual({ height: 500, offsetTop: 0, isKeyboardOpen: true });

      act(() => {
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
        mockVV.height = 844;
        mockVV.dispatchEvent(new Event('resize'));
      });

      expect(result.current.isKeyboardOpen).toBe(false);
    });

    it('scrolls focused dialog inputs into view on visualViewport resize', () => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
      const mockVV = createMockVisualViewport(844, 0);
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: mockVV });

      const dialog = document.createElement('div');
      dialog.setAttribute('role', 'dialog');
      const input = document.createElement('input');
      const scrollSpy = vi.fn();
      input.scrollIntoView = scrollSpy;
      dialog.appendChild(input);
      document.body.appendChild(dialog);
      input.focus();

      renderHook(() => useVisualViewport(false));

      act(() => {
        mockVV.height = 520;
        mockVV.dispatchEvent(new Event('resize'));
      });

      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });
      dialog.remove();
    });

    it('HeroUIWrapper mounts useVisualViewport(true) and syncs root CSS variables', () => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
      const mockVV = createMockVisualViewport(620, 12);
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: mockVV });

      const { unmount } = render(
        <HeroUIWrapper>
          <div>App Shell</div>
        </HeroUIWrapper>
      );

      expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('620px');
      expect(document.documentElement.style.getPropertyValue('--vvt')).toBe('12px');

      unmount();
      expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('');
      expect(document.documentElement.style.getPropertyValue('--vvt')).toBe('');
    });
  });

  describe('modal utilities', () => {
    it('exports non-dismissable inside-scrolling APP_MODAL_PROPS and merges slot classNames', () => {
      expect(APP_MODAL_PROPS.isDismissable).toBe(false);
      expect(APP_MODAL_PROPS.backdrop).toBe('blur');
      expect(APP_MODAL_PROPS.scrollBehavior).toBe('inside');
      expect(APP_MODAL_PROPS.placement).toBe('center');

      const merged = mergeModalClassNames({
        base: 'max-w-2xl rounded-[28px]',
        header: 'border-b pb-4',
      });

      expect(merged.wrapper).toContain('h-[var(--vvh,100dvh)]');
      expect(merged.wrapper).toContain('top-[var(--vvt,0px)]');
      expect(merged.base).toContain('mx-0 my-0 sm:mx-0 sm:my-0');
      expect(merged.base).toContain('overflow-hidden flex flex-col');
      expect(merged.base).toContain('max-w-2xl rounded-[28px]');
      expect(merged.backdrop).toContain('pointer-events-none');
      // Header reserve must clear the absolute close button (40px + 12px offset)
      // so right-aligned header content never sits beside/overlapping the X.
      expect(merged.header).toContain('shrink-0 pr-16');
      expect(merged.header).toContain('border-b pb-4');
      expect(merged.body).toContain('flex-1 min-h-0 overflow-y-auto overscroll-contain');
      expect(merged.footer).toContain('shrink-0 flex-wrap gap-2');
      expect(merged.closeButton).toContain('min-w-[40px] min-h-[40px]');
    });
  });

  describe('real HeroUI Modal close and dismiss guardrails', () => {
    it('AccountModal prevents outside click dismissal, omits data-dismissable="true", sets pointer-events-none backdrop, and closes via close button', () => {
      const onClose = vi.fn();

      render(
        <AccountModal isOpen={true} onClose={onClose} onSuccess={vi.fn()} />
      );

      const dialog = screen.getByRole('dialog');
      // HeroUI's dataAttr(false) omits data-dismissable (whereas isDismissable=true sets data-dismissable="true")
      expect(dialog).not.toHaveAttribute('data-dismissable');
      expect(document.querySelector('.backdrop-blur-md')).toHaveClass('pointer-events-none');

      // Clicking outside the dialog (document.body / wrapper) must NOT dismiss
      fireEvent.pointerDown(document.body);
      fireEvent.click(document.body);
      if (dialog.parentElement) {
        fireEvent.pointerDown(dialog.parentElement);
        fireEvent.click(dialog.parentElement);
      }
      expect(onClose).not.toHaveBeenCalled();

      // Clicking the explicit close button MUST dismiss
      const closeButton = screen.getByRole('button', { name: 'Close' });
      fireEvent.click(closeButton);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('ProfileModal omits data-dismissable="true" and only closes via explicit close action', () => {
      const onClose = vi.fn();

      render(
        <ProfileModal isOpen={true} onClose={onClose} user={mockUser} />
      );

      const dialog = screen.getByRole('dialog');
      expect(dialog).not.toHaveAttribute('data-dismissable');

      fireEvent.mouseDown(document.body);
      fireEvent.click(document.body);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('SettingsModal omits data-dismissable="true", stacks API key row cleanly, and closes via Close button', async () => {
      const onClose = vi.fn();

      render(<SettingsModal isOpen={true} onClose={onClose} />);

      const dialog = await screen.findByRole('dialog');
      expect(dialog).not.toHaveAttribute('data-dismissable');

      // Clicking backdrop / document.body must not call onClose
      fireEvent.pointerDown(document.body);
      fireEvent.click(document.body);
      expect(onClose).not.toHaveBeenCalled();

      // Verify responsive API key row stacking classes
      fireEvent.click(screen.getByRole('button', { name: /Asisten AI & Kunci Pribadi/i }));
      fireEvent.click(screen.getByRole('button', { name: /Kunci API Pribadi/i }));
      const apiKeyInput = screen.getByLabelText(/Kunci API/i);
      const apiKeyRow = apiKeyInput.parentElement?.parentElement;
      expect(apiKeyRow).toHaveClass('flex-col', 'sm:flex-row');

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    type ModalCase = {
      name: string;
      renderModal: (onClose: () => void) => ReactElement;
      openModal?: () => void;
      usesExternalOnClose: boolean;
    };

    const modalCases: ModalCase[] = [
      {
        name: 'CategoryManagerModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <CategoryManagerModal
            isOpen={true}
            onClose={onClose}
            onSuccess={vi.fn()}
            categories={[]}
          />
        ),
      },
      {
        name: 'DepositVaultModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <DepositVaultModal
            isOpen={true}
            onClose={onClose}
            onSuccess={vi.fn()}
            vault={mockSavingsVault}
            accounts={[mockAccount]}
          />
        ),
      },
      {
        name: 'PayBillModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <PayBillModal
            isOpen={true}
            onClose={onClose}
            onSuccess={vi.fn()}
            vault={mockBillVault}
            accounts={[mockAccount]}
          />
        ),
      },
      {
        name: 'SimulatePurchaseModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <SimulatePurchaseModal isOpen={true} onClose={onClose} />
        ),
      },
      {
        name: 'VaultModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <VaultModal isOpen={true} onClose={onClose} onSuccess={vi.fn()} />
        ),
      },
      {
        name: 'ManualTransactionModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <ManualTransactionModal
            isOpen={true}
            onClose={onClose}
            accounts={[mockAccount]}
            categories={[]}
            vaults={[mockSavingsVault]}
            onSuccess={vi.fn()}
          />
        ),
      },
      {
        name: 'LumpSumAllocationModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <LumpSumAllocationModal
            isOpen={true}
            onClose={onClose}
            onSuccess={vi.fn()}
            vaults={[mockSavingsVault, mockBillVault]}
            accounts={[mockAccount]}
          />
        ),
      },
      {
        name: 'TransactionsTable delete modal',
        usesExternalOnClose: false,
        renderModal: () => (
          <TransactionsTable
            transactions={[mockTransaction]}
            onDelete={vi.fn()}
            accounts={[mockAccount]}
          />
        ),
        openModal: () => {
          fireEvent.click(screen.getAllByRole('button', { name: 'Hapus transaksi' })[0]);
        },
      },
      {
        name: 'ProviderModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <ProviderModal isOpen={true} onClose={onClose} onSaved={vi.fn()} />
        ),
      },
      {
        name: 'DiscoverModelsModal',
        usesExternalOnClose: true,
        renderModal: (onClose) => (
          <DiscoverModelsModal
            isOpen={true}
            onClose={onClose}
            provider={mockProvider}
            onImported={vi.fn()}
          />
        ),
      },
      {
        name: 'VaultsView delete modal',
        usesExternalOnClose: false,
        renderModal: () => (
          <VaultsView
            vaults={[mockSavingsVault]}
            accounts={[mockAccount]}
            isLoading={false}
            errorMessage={null}
            onDismissError={vi.fn()}
            onToggleLock={vi.fn()}
            onEditVault={vi.fn()}
            onDeleteVault={vi.fn()}
            onOpenCreateVault={vi.fn()}
          />
        ),
        openModal: () => {
          fireEvent.click(screen.getByRole('button', { name: 'Hapus pos dana' }));
        },
      },
    ];

    it.each(modalCases)(
      '$name omits data-dismissable="true", keeps backdrop pointer-events-none, ignores outside clicks, and closes via Close button',
      async ({ renderModal, openModal, usesExternalOnClose }) => {
        const onClose = vi.fn();

        render(renderModal(onClose));
        if (openModal) {
          openModal();
        }

        const dialog = await screen.findByRole('dialog');
        expect(dialog).not.toHaveAttribute('data-dismissable');
        expect(document.querySelector('.backdrop-blur-md')).toHaveClass('pointer-events-none');

        fireEvent.pointerDown(document.body);
        fireEvent.click(document.body);
        if (dialog.parentElement) {
          fireEvent.pointerDown(dialog.parentElement);
          fireEvent.click(dialog.parentElement);
        }
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        if (usesExternalOnClose) {
          expect(onClose).not.toHaveBeenCalled();
        }

        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        if (usesExternalOnClose) {
          expect(onClose).toHaveBeenCalledTimes(1);
        } else {
          await waitFor(() => {
            expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
          });
        }
      }
    );
  });
});
