import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { APP_CONFIG } from '../config/app';
import { useLanguage } from '../hooks/useLanguage';
import { Logo } from '../components/ui/Logo';
import { SafeImage } from '../components/ui/SafeImage';
import { ThemeToggle } from '../components/ui/ThemeToggle';
import { LanguageSwitcher } from '../components/ui/LanguageSwitcher';

export function AuthLayout({ children }: { children: ReactNode }) {
  const { t } = useLanguage();

  return (
    <div className="min-h-screen grid grid-cols-1 lg:grid-cols-12 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-between px-6 py-8 sm:px-10 lg:px-12">
        <div className="flex items-center justify-between gap-4">
          <Logo to="/" />
          <div className="flex items-center gap-2">
            <LanguageSwitcher />
            <ThemeToggle />
          </div>
        </div>

        <div className="mx-auto w-full max-w-md py-10">{children}</div>

        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <ShieldCheck className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <span>{t.auth.securityNote}</span>
        </div>
      </div>

      <div className="hidden lg:flex lg:col-span-6 xl:col-span-7 relative overflow-hidden bg-slate-900 items-end">
        <SafeImage
          src={APP_CONFIG.images.securityVisual}
          alt={t.auth.brandPitchTitle}
          className="absolute inset-0 h-full w-full"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-slate-950/20" />
        <div className="relative z-10 max-w-xl p-12 space-y-4">
          <p className="text-xs font-medium text-blue-300">
            {t.meta.brand} · {t.meta.demoBadge}
          </p>
          <h2 className="text-3xl font-semibold tracking-tight text-white text-balance leading-tight">
            {t.auth.brandPitchTitle}
          </h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            {t.auth.brandPitchDesc}
          </p>
        </div>
      </div>
    </div>
  );
}
