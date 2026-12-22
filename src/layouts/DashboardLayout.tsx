import { useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  CreditCard,
  HelpCircle,
  Info,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Settings,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useLanguage } from '../hooks/useLanguage';
import { Logo } from '../components/ui/Logo';
import { ThemeToggle } from '../components/ui/ThemeToggle';
import { LanguageSwitcher } from '../components/ui/LanguageSwitcher';

interface DashboardLayoutProps {
  children: ReactNode;
  pageTitle?: string;
}

export function DashboardLayout({ children, pageTitle }: DashboardLayoutProps) {
  const { user, logout } = useAuth();
  const { t, isRtl } = useLanguage();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { to: '/dashboard', label: t.nav.overview, icon: LayoutDashboard, end: true },
    { to: '/devices', label: t.nav.devices, icon: Smartphone, end: false },
    { to: '/activity', label: t.nav.activity, icon: Activity, end: true },
    { to: '/subscription', label: t.nav.subscription, icon: CreditCard, end: true },
    { to: '/security', label: t.nav.securityCenter, icon: ShieldCheck, end: true },
    { to: '/settings', label: t.nav.settings, icon: Settings, end: true },
    { to: '/help', label: t.nav.helpCenter, icon: HelpCircle, end: true },
  ];

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const activeNav = navItems.find((item) =>
    item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)
  );
  const breadcrumbTitle = pageTitle || activeNav?.label || t.nav.overview;

  const CollapseIcon = isRtl
    ? collapsed
      ? PanelRightOpen
      : PanelRightClose
    : collapsed
    ? PanelLeftOpen
    : PanelLeftClose;

  const sidebarContent = (isMobileDrawer: boolean) => (
    <div className="flex h-full flex-col bg-white dark:bg-slate-900 border-e border-slate-200 dark:border-slate-800">
      <div
        className={`flex h-16 items-center border-b border-slate-200 dark:border-slate-800 px-4 ${
          collapsed && !isMobileDrawer ? 'justify-center' : 'justify-between'
        }`}
      >
        <Logo to="/dashboard" compact={collapsed && !isMobileDrawer} />
        {isMobileDrawer ? (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label={t.common.closeMenu}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileOpen(false)}
              title={collapsed && !isMobileDrawer ? item.label : undefined}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  collapsed && !isMobileDrawer ? 'justify-center px-2' : ''
                } ${
                  isActive
                    ? 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {(!collapsed || isMobileDrawer) && <span className="truncate">{item.label}</span>}
            </NavLink>
          );
        })}
      </nav>

      <div className="border-t border-slate-200 dark:border-slate-800 p-3 space-y-2">
        {(!collapsed || isMobileDrawer) && user && (
          <Link
            to="/settings"
            onClick={() => setMobileOpen(false)}
            className="flex items-center gap-3 rounded-lg px-2.5 py-2 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-100 dark:bg-indigo-500/20 text-xs font-semibold text-indigo-700 dark:text-indigo-300 shrink-0">
              {user.fullName
                .split(' ')
                .map((n) => n[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                {user.fullName}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {user.email}
              </p>
            </div>
          </Link>
        )}

        <button
          type="button"
          onClick={handleLogout}
          title={collapsed && !isMobileDrawer ? t.nav.signOut : undefined}
          className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-500/10 dark:hover:text-rose-400 transition-colors cursor-pointer ${
            collapsed && !isMobileDrawer ? 'justify-center px-2' : ''
          }`}
        >
          <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
          {(!collapsed || isMobileDrawer) && <span>{t.nav.signOut}</span>}
        </button>

        {!isMobileDrawer && (
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-label={collapsed ? t.common.expandSidebar : t.common.collapseSidebar}
            className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer ${
              collapsed ? 'justify-center px-2' : ''
            }`}
          >
            <CollapseIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {!collapsed && <span>{t.common.collapseSidebar}</span>}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop sidebar */}
      <aside
        className={`hidden lg:block shrink-0 sticky top-0 h-screen transition-[width] duration-200 ${
          collapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        {sidebarContent(false)}
      </aside>

      {/* Mobile drawer sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/55 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[82vw] h-full shadow-xl">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-slate-950/90 backdrop-blur-md px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label={t.common.openMenu}
              className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 shrink-0"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 dark:text-slate-500 hidden sm:inline whitespace-nowrap">
                {t.meta.brand}
              </span>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {breadcrumbTitle}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </header>

        {/* Honest preview mode notice */}
        <div className="border-b border-blue-200/70 dark:border-blue-900/50 bg-blue-50/70 dark:bg-blue-950/30 px-4 sm:px-6 lg:px-8 py-2">
          <div className="mx-auto max-w-7xl flex items-start sm:items-center gap-2 text-xs text-blue-900 dark:text-blue-200">
            <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 sm:mt-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <span>{t.meta.demoBanner}</span>
          </div>
        </div>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <div className="mx-auto max-w-7xl animate-surface-enter">{children}</div>
        </main>
      </div>
    </div>
  );
}
