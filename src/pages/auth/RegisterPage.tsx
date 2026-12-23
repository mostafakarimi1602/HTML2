import { Link } from 'react-router-dom';
import { Smartphone } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { Button } from '../../components/ui/Button';

export function RegisterPage() {
  const { t } = useLanguage();

  return (
    <AuthLayout>
      <div className="space-y-6">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400">
          <Smartphone className="h-5 w-5" aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.auth.registerTitle}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.auth.registerSubtitle}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="space-y-1.5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              {t.auth.androidOnlyNoticeTitle}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.auth.androidOnlyNoticeDesc}
            </p>
          </div>

          <ol className="list-decimal list-inside space-y-2 border-t border-slate-200 dark:border-slate-800 pt-4 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
            <li>{t.auth.androidOnlyStep1}</li>
            <li>{t.auth.androidOnlyStep2}</li>
            <li>{t.auth.androidOnlyStep3}</li>
          </ol>
        </div>

        <div className="space-y-3">
          <Link to="/login" className="block">
            <Button fullWidth>{t.auth.backToLogin}</Button>
          </Link>
          <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
            {t.auth.haveAccount}
          </p>
        </div>
      </div>
    </AuthLayout>
  );
}
