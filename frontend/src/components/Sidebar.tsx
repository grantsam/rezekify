import React from 'react';
import { Button } from '@heroui/react';
import {
  LayoutDashboard,
  Sparkles,
  ReceiptText,
  Shield,
  ShieldCheck,
  Settings,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Sun,
  Moon,
} from 'lucide-react';
import { Account, User } from '../types/api';

// @ts-ignore
import rezekifyLogo from '../assets/icon_text_rezekify.png';
// @ts-ignore
import rezekifyIcon from '../assets/icon_rezekify.png';

export interface SidebarProps {
  activeView: 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings';
  onViewChange: (view: 'overview' | 'ledger' | 'vaults' | 'chat' | 'settings') => void;
  accounts?: Account[];
  transactionCount?: number;
  upcomingBillsCount?: number;
  user: User | null;
  onLogout: () => void;
  onOpenCreateAccount?: () => void;
  onOpenSettings?: () => void;
  onOpenAdmin?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  isDarkMode?: boolean;
  onToggleTheme?: () => void;
  onOpenProfile?: () => void;
  isSettingsOpen?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onViewChange,
  transactionCount,
  upcomingBillsCount,
  user,
  onLogout,
  onOpenSettings,
  onOpenAdmin,
  isCollapsed = false,
  onToggleCollapse,
  isDarkMode = true,
  onToggleTheme,
  onOpenProfile,
  isSettingsOpen = false,
}) => {
  const getUserInitials = (name?: string): string => {
    if (!name) return 'U';
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.trim().slice(0, 2).toUpperCase() || 'U';
  };

  const navItems = [
    { id: 'overview' as const, label: 'Ringkasan', icon: LayoutDashboard },
    { id: 'chat' as const, label: 'Asisten AI', icon: Sparkles },
    {
      id: 'ledger' as const,
      label: 'Riwayat Transaksi',
      icon: ReceiptText,
      badge: transactionCount !== undefined ? transactionCount : undefined,
    },
    {
      id: 'vaults' as const,
      label: 'Tagihan & Tabungan',
      icon: ShieldCheck,
      badge: upcomingBillsCount !== undefined && upcomingBillsCount > 0 ? upcomingBillsCount : undefined,
    },
    { id: 'settings' as const, label: 'Pengaturan', icon: Settings },
  ];

  return (
    <aside
      className={`hidden md:flex flex-col justify-between border-r border-slate-200/80 dark:border-zinc-800/80 bg-white/85 dark:bg-[#141417]/90 backdrop-blur-2xl fixed top-0 left-0 bottom-0 h-screen transition-[width,padding] duration-200 ease-out select-none z-30 shrink-0 overflow-hidden ${
        isCollapsed ? 'w-24 p-3' : 'w-64 p-4'
      }`}
    >
      <div className="flex flex-col gap-5 overflow-y-auto overflow-x-hidden no-scrollbar flex-1 w-full">
        {/* Top Brand Logo & Toggle Button */}
        <div
          className={`flex items-center pb-3 border-b border-slate-200/60 dark:border-zinc-800/80 shrink-0 w-full ${
            isCollapsed ? 'flex-col gap-3 justify-center' : 'justify-between'
          }`}
        >
          <div className="flex items-center justify-center overflow-hidden">
            <span className="sr-only">Rezekify</span>
            {!isCollapsed ? (
              <img
                src={rezekifyLogo}
                alt="Rezekify Logo"
                className="h-9 w-auto object-contain"
                onError={(e) => {
                  (e.target as HTMLImageElement).src = rezekifyIcon;
                }}
              />
            ) : (
              <img
                src={rezekifyIcon}
                alt="Rezekify Icon"
                className="w-9 h-9 object-contain drop-shadow-sm"
              />
            )}
          </div>

          {onToggleCollapse && (
            <Button
              isIconOnly
              size="sm"
              variant="light"
              onPress={onToggleCollapse}
              aria-label={isCollapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}
              className="p-1 min-w-[38px] min-h-[38px] text-slate-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white bg-transparent rounded-xl"
            >
              {isCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </Button>
          )}
        </div>

        {/* Navigation Items */}
        <nav className="flex flex-col gap-2 shrink-0 items-center w-full" aria-label="Menu Utama">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = isSettingsOpen ? item.id === 'settings' : activeView === item.id;
            return (
              <Button
                key={item.id}
                variant="light"
                onPress={() => {
                  if (item.id === 'settings' && onOpenSettings) {
                    onOpenSettings();
                    return;
                  }
                  onViewChange(item.id);
                }}
                title={item.label}
                aria-current={isActive ? 'page' : undefined}
                className={`transition-all duration-200 font-bold ${
                  isCollapsed
                    ? 'w-12 h-12 min-w-[48px] p-0 rounded-2xl flex items-center justify-center mx-auto'
                    : 'w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl text-xs min-h-[42px] h-auto'
                } ${
                  isActive
                    ? 'bg-gradient-to-r from-emerald-600 to-teal-500 dark:bg-zinc-800/80 text-white shadow-md shadow-emerald-900/20 border border-emerald-500/30'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800/50 bg-transparent'
                }`}
              >
                <div className="flex items-center justify-center gap-3 truncate">
                  <Icon className={`w-5 h-5 shrink-0 ${isActive ? 'text-white' : 'text-slate-600 dark:text-zinc-400'}`} />
                  {!isCollapsed && <span className="truncate">{item.label}</span>}
                </div>
                {!isCollapsed && item.badge !== undefined && (
                  <span
                    className={`text-[10px] py-0.5 px-2 rounded-lg font-mono font-bold ${
                      item.id === 'vaults'
                        ? 'bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30'
                        : isActive
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </Button>
            );
          })}
          {user?.is_admin === true && (
            <Button
              variant="light"
              onPress={() => {
                if (onOpenAdmin) {
                  onOpenAdmin();
                  return;
                }
                if (typeof window !== 'undefined') {
                  window.location.assign('/admin');
                }
              }}
              title="Panel Admin"
              className={`transition-all duration-200 font-bold ${
                isCollapsed
                  ? 'w-12 h-12 min-w-[48px] p-0 rounded-2xl flex items-center justify-center mx-auto'
                  : 'w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl text-xs min-h-[42px] h-auto'
              } text-slate-600 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800/50 bg-transparent`}
            >
              <div className="flex items-center justify-center gap-3 truncate">
                <Shield className="w-5 h-5 shrink-0 text-slate-600 dark:text-zinc-400" />
                {!isCollapsed && <span className="truncate">Panel Admin</span>}
              </div>
            </Button>
          )}
        </nav>
      </div>

      {/* Footer: User profile, Theme Toggle, & Logout */}
      <div className="flex flex-col gap-2.5 pt-3 border-t border-slate-200/60 dark:border-zinc-800/80 shrink-0 w-full overflow-hidden">
        {!isCollapsed && (
          <div
            className={`flex items-center gap-2 px-3 py-1.5 rounded-xl text-[11px] font-extrabold border ${
              user?.telegram_chat_id
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                : 'bg-slate-100 dark:bg-zinc-900/60 border-slate-200 dark:border-zinc-800/80 text-slate-600 dark:text-zinc-400'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                user?.telegram_chat_id ? 'bg-emerald-500 animate-pulse' : 'bg-slate-500'
              }`}
            />
            <span className="truncate">{user?.telegram_chat_id ? 'Telegram Terhubung' : 'Telegram Belum Terhubung'}</span>
          </div>
        )}

        <div
          className={`flex items-center w-full ${
            isCollapsed ? 'flex-col gap-3 justify-center' : 'justify-between gap-1'
          }`}
        >
          {/* User Profile Trigger */}
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label="Buka Profil Pengguna"
            title="Buka Profil Pengguna"
            className="flex items-center gap-2.5 overflow-hidden cursor-pointer hover:opacity-80 transition-opacity p-1 rounded-xl min-h-[40px] min-w-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/80"
          >
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white text-xs font-black flex items-center justify-center shrink-0 shadow-sm">
              {getUserInitials(user?.full_name)}
            </div>
            {!isCollapsed && (
              <span className="text-xs font-bold text-slate-800 dark:text-white truncate max-w-[90px]">
                {user?.full_name || 'Pengguna'}
              </span>
            )}
          </button>

          {/* Action Buttons */}
          <div className={`flex items-center ${isCollapsed ? 'flex-col gap-2' : 'gap-1'}`}>
            {onToggleTheme && (
              <Button
                isIconOnly
                size="sm"
                variant="light"
                onPress={onToggleTheme}
                aria-label="Ubah Tema"
                title={isDarkMode ? 'Mode Terang' : 'Mode Gelap'}
                className="p-1 min-w-[38px] min-h-[38px] text-slate-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white bg-transparent rounded-xl"
              >
                {isDarkMode ? (
                  <Sun className="w-4 h-4 text-amber-400" />
                ) : (
                  <Moon className="w-4 h-4 text-slate-600" />
                )}
              </Button>
            )}

            <Button
              isIconOnly
              size="sm"
              variant="light"
              onPress={onLogout}
              aria-label="Keluar"
              title="Keluar"
              className="p-1 min-w-[38px] min-h-[38px] text-slate-600 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400 bg-transparent rounded-xl"
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </div>
    </aside>
  );
};