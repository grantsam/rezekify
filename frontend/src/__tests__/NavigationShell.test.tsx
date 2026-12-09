import { act, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { Sidebar } from '../components/Sidebar';
import { BottomDock } from '../components/BottomDock';
import { AppLayout } from '../components/AppLayout';
import { Account, User } from '../types/api';

describe('Navigation Shell Components', () => {
  const mockUser: User = {
    id: 'usr-1',
    email: 'budi@rezekify.id',
    full_name: 'Budi Santoso',
    telegram_chat_id: 998877,
  };

  const mockAccounts: Account[] = [
    { id: 'acc-1', name: 'BCA Utama', account_type: 'BANK', current_balance: 2500000, is_active: true },
    { id: 'acc-2', name: 'GoPay', account_type: 'EWALLET', current_balance: 350000, is_active: true },
  ];

  it('renders Sidebar with brand and navigation links without accounts list', () => {
    const handleViewChange = vi.fn();
    const handleOpenCreateAccount = vi.fn();
    const handleLogout = vi.fn();

    render(
      <Sidebar
        activeView="overview"
        onViewChange={handleViewChange}
        accounts={mockAccounts}
        transactionCount={42}
        user={mockUser}
        onLogout={handleLogout}
        onOpenCreateAccount={handleOpenCreateAccount}
      />
    );

    expect(screen.getByText('Rezekify')).toBeInTheDocument();
    expect(screen.getByText('Ringkasan')).toBeInTheDocument();
    expect(screen.getByText('Buku Besar')).toBeInTheDocument();
    expect(screen.getByText('Tagihan & Tabungan')).toBeInTheDocument();
    expect(screen.getByText('Pengaturan')).toBeInTheDocument();

    expect(screen.queryByText('Rekening Kas')).not.toBeInTheDocument();
    expect(screen.queryByText('BCA Utama')).not.toBeInTheDocument();
    expect(screen.queryByText('GoPay')).not.toBeInTheDocument();

    expect(screen.getByText(/Terhubung/i)).toBeInTheDocument();
    expect(screen.getByText('Budi Santoso')).toBeInTheDocument();
    expect(screen.getByText('BS')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Buku Besar'));
    expect(handleViewChange).toHaveBeenCalledWith('ledger');

    expect(screen.getByRole('button', { name: /AI Copilot/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /AI Copilot/i }));
    expect(handleViewChange).toHaveBeenCalledWith('chat');

    fireEvent.click(screen.getByRole('button', { name: /Keluar/i }));
    expect(handleLogout).toHaveBeenCalledTimes(1);
  });

  it('opens profile and logs out from the mobile account control', () => {
    const handleOpenProfile = vi.fn();
    const handleLogout = vi.fn();
    render(
      <AppLayout
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={handleLogout}
        onOpenCreateAccount={vi.fn()}
        onOpenProfile={handleOpenProfile}
      >
        <div>Dashboard</div>
      </AppLayout>
    );

    const accountControl = screen.getByRole('button', { name: /Akun Budi Santoso/i });
    expect(accountControl.tagName).toBe('BUTTON');
    fireEvent.click(accountControl);
    expect(handleOpenProfile).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole('button', { name: /Keluar/i })[0]);
    expect(handleLogout).toHaveBeenCalledTimes(1);
  });

  it('desktop profile is a native keyboard button', () => {
    const handleOpenProfile = vi.fn();
    render(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onOpenProfile={handleOpenProfile}
      />
    );

    const profileButton = screen.getByText('BS').closest('button');
    expect(profileButton).not.toBeNull();
    expect(profileButton?.tagName).toBe('BUTTON');
    fireEvent.keyDown(profileButton!, { key: 'Enter' });
    fireEvent.click(profileButton!);
    expect(handleOpenProfile).toHaveBeenCalledTimes(1);
  });

  it('toggles Sidebar collapse state cleanly without accounts', () => {
    const { rerender } = render(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        isCollapsed={false}
      />
    );

    expect(screen.getByText('Ringkasan')).toBeInTheDocument();

    rerender(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        isCollapsed={true}
      />
    );

    expect(screen.queryByText('Ringkasan')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Daftar Rekening Ringkas')).not.toBeInTheDocument();
  });

  it('renders BottomDock with 4 tabs and elevated center AI Copilot button with onQuickCapturePress', () => {
    const handleViewChange = vi.fn();
    const handleQuickCapture = vi.fn();

    render(
      <BottomDock
        activeView="ledger"
        onViewChange={handleViewChange}
        onQuickCapturePress={handleQuickCapture}
      />
    );

    expect(screen.getByRole('button', { name: /Ringkasan/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Buku Besar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tagihan & Tabungan/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pengaturan/i })).toBeInTheDocument();

    const quickCaptureBtn = screen.getByRole('button', { name: /ai copilot/i });
    expect(quickCaptureBtn).toBeInTheDocument();

    fireEvent.click(quickCaptureBtn);
    expect(handleQuickCapture).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Tagihan & Tabungan/i }));
    expect(handleViewChange).toHaveBeenCalledWith('vaults');
  });

  it('renders Sidebar "AI Copilot" navigation item and triggers onViewChange("chat") when clicked', () => {
    const handleViewChange = vi.fn();
    render(
      <Sidebar
        activeView="overview"
        onViewChange={handleViewChange}
        accounts={[]}
        user={null}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      />
    );

    const copilotBtn = screen.getByRole('button', { name: /ai copilot/i });
    expect(copilotBtn).toBeInTheDocument();
    fireEvent.click(copilotBtn);
    expect(handleViewChange).toHaveBeenCalledWith('chat');
  });

  it('triggers onViewChange("chat") when BottomDock center elevated button is clicked without onQuickCapturePress', () => {
    const handleViewChange = vi.fn();
    render(<BottomDock activeView="overview" onViewChange={handleViewChange} />);

    const copilotBtn = screen.getByRole('button', { name: /ai copilot/i });
    expect(copilotBtn).toBeInTheDocument();
    fireEvent.click(copilotBtn);
    expect(handleViewChange).toHaveBeenCalledWith('chat');
  });

  it('renders AppLayout with Sidebar, BottomDock, and children (Review Focus 5)', () => {
    const handleViewChange = vi.fn();

    render(
      <AppLayout
        activeView="overview"
        onViewChange={handleViewChange}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      >
        <div data-testid="dashboard-content">Konten Dashboard</div>
      </AppLayout>
    );

    expect(screen.getByTestId('dashboard-content')).toBeInTheDocument();
    expect(screen.getAllByText('Rezekify')[0]).toBeInTheDocument();
  });

  it('applies emerald active styling and checks collapse toggle in Sidebar', () => {
    const handleToggleCollapse = vi.fn();
    render(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
        onToggleCollapse={handleToggleCollapse}
      />
    );

    const activeNavBtn = screen.getByRole('button', { name: /Ringkasan/i });
    expect(activeNavBtn).toHaveClass('bg-gradient-to-r');
    expect(activeNavBtn).toHaveClass('from-emerald-600');
    expect(activeNavBtn).toHaveClass('to-teal-500');

    const activeIcon = activeNavBtn.querySelector('svg');
    expect(activeIcon).toHaveClass('text-white');

    const collapseBtn = screen.getByRole('button', { name: /Ciutkan sidebar/i });
    expect(collapseBtn).toBeInTheDocument();
  });

  it('renders Telegram active indicator and user avatar with semantic emerald design tokens', () => {
    render(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      />
    );

    const telegramStatus = screen.getByText('Telegram Terhubung');
    const dot = telegramStatus.previousElementSibling;
    expect(dot).toHaveClass('bg-emerald-500');

    const avatar = screen.getByText('BS');
    expect(avatar).toHaveClass('from-emerald-600', 'to-teal-500');
  });

  it('applies emerald active styling to BottomDock active navigation item', () => {
    render(<BottomDock activeView="ledger" onViewChange={vi.fn()} />);

    const activeBtn = screen.getByRole('button', { name: /Buku Besar/i });
    expect(activeBtn).toHaveClass('text-[#10B981]');
    expect(activeBtn).toHaveClass('font-extrabold');

    const inactiveBtn = screen.getByRole('button', { name: /Ringkasan/i });
    expect(inactiveBtn).not.toHaveClass('text-[#10B981]');
  });

  it('renders badge for upcoming bills on vaults menu in Sidebar when upcomingBillsCount > 0', () => {
    render(
      <Sidebar
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        upcomingBillsCount={3}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      />
    );

    const vaultsBtn = screen.getByRole('button', { name: /Tagihan & Tabungan/i });
    expect(vaultsBtn).toBeInTheDocument();
    expect(vaultsBtn).toHaveTextContent('3');
  });

  it('renders amber indicator dot on Vaults tab in BottomDock when upcomingBillsCount > 0', () => {
    const { container } = render(
      <BottomDock activeView="overview" onViewChange={vi.fn()} upcomingBillsCount={2} />
    );

    const vaultsBtn = screen.getByRole('button', { name: /Tagihan & Tabungan/i });
    expect(vaultsBtn).toBeInTheDocument();
    const dot = container.querySelector('.bg-amber-400');
    expect(dot).toBeInTheDocument();
  });

  const originalVisualViewportDescriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const originalInnerHeightDescriptor = Object.getOwnPropertyDescriptor(window, 'innerHeight');

  afterEach(() => {
    if (originalVisualViewportDescriptor) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewportDescriptor);
    } else {
      delete (window as unknown as { visualViewport?: VisualViewport }).visualViewport;
    }

    if (originalInnerHeightDescriptor) {
      Object.defineProperty(window, 'innerHeight', originalInnerHeightDescriptor);
    }
  });

  it('does not apply animate-pulse to BottomDock AI Copilot Sparkles icon', () => {
    render(<BottomDock activeView="overview" onViewChange={vi.fn()} />);

    const copilotBtn = screen.getByRole('button', { name: /ai copilot/i });
    const icon = copilotBtn.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon).not.toHaveClass('animate-pulse');
  });

  it('hides BottomDock on chat view when mobile keyboard is open, while keeping it visible on overview or when closed', () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const mockVV = new EventTarget() as EventTarget & { height: number; offsetTop: number };
    mockVV.height = 844;
    mockVV.offsetTop = 0;
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: mockVV });

    const { container, rerender } = render(
      <AppLayout
        activeView="chat"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      >
        <div>Chat Content</div>
      </AppLayout>
    );

    const rootEl = container.firstElementChild as HTMLElement;
    const sidebar = container.querySelector('aside');
    const contentWrapper = sidebar?.nextElementSibling as HTMLElement;
    const globalHeader = contentWrapper.querySelector('header');
    expect(rootEl).toHaveClass('h-[var(--vvh,100dvh)]', 'max-h-[var(--vvh,100dvh)]', 'overflow-clip');
    expect(contentWrapper).toHaveClass('h-full', 'max-h-full', 'overflow-clip', 'pb-16', 'md:pb-0');
    expect(globalHeader).toHaveClass('flex');
    expect(globalHeader).not.toHaveClass('hidden');
    expect(screen.getByRole('navigation', { name: /Navigasi Bawah/i })).toBeInTheDocument();

    act(() => {
      mockVV.height = 480;
      mockVV.dispatchEvent(new Event('resize'));
    });

    expect(contentWrapper).toHaveClass('pb-0', 'md:pb-0');
    expect(contentWrapper).not.toHaveClass('pb-16');
    expect(globalHeader).toHaveClass('hidden', 'md:flex');
    expect(screen.queryByRole('navigation', { name: /Navigasi Bawah/i })).not.toBeInTheDocument();

    // Closing the keyboard on chat view restores the mobile global header and BottomDock
    act(() => {
      mockVV.height = 844;
      mockVV.dispatchEvent(new Event('resize'));
    });

    expect(globalHeader).toHaveClass('flex');
    expect(globalHeader).not.toHaveClass('hidden');
    expect(contentWrapper).toHaveClass('pb-16', 'md:pb-0');
    expect(screen.getByRole('navigation', { name: /Navigasi Bawah/i })).toBeInTheDocument();

    // Re-open keyboard, then switch back to overview: BottomDock and global header remain visible
    act(() => {
      mockVV.height = 480;
      mockVV.dispatchEvent(new Event('resize'));
    });
    expect(globalHeader).toHaveClass('hidden', 'md:flex');

    rerender(
      <AppLayout
        activeView="overview"
        onViewChange={vi.fn()}
        accounts={mockAccounts}
        user={mockUser}
        onLogout={vi.fn()}
        onOpenCreateAccount={vi.fn()}
      >
        <div>Overview Content</div>
      </AppLayout>
    );

    expect(globalHeader).toHaveClass('flex');
    expect(globalHeader).not.toHaveClass('hidden');
    expect(contentWrapper).toHaveClass('min-h-[var(--vvh,100dvh)]', 'pb-20', 'md:pb-6');
    expect(contentWrapper).not.toHaveClass('overflow-clip');
    expect(contentWrapper).not.toHaveClass('overflow-hidden');
    expect(screen.getByRole('navigation', { name: /Navigasi Bawah/i })).toBeInTheDocument();
  });
});
