import { Link } from 'react-router-dom';
import { useLanguage } from '../hooks/useLanguage';
import { Logo } from '../components/ui/Logo';
import { Button } from '../components/ui/Button';

export function NotFoundPage() {
  const { t } = useLanguage();

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 px-6 text-center space-y-6">
      <Logo to="/" />
      <div className="space-y-2 max-w-md">
        <p className="font-mono text-sm font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
          404
        </p>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">
          {t.notFound.title}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{t.notFound.desc}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link to="/">
          <Button variant="outline">{t.notFound.homeBtn}</Button>
        </Link>
        <Link to="/dashboard">
          <Button>{t.notFound.dashboardBtn}</Button>
        </Link>
      </div>
    </div>
  );
}
