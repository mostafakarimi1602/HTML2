import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { authService } from '../../services/authService';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';

export function ResetPasswordPage() {
  const { t } = useLanguage();
  const [searchParams] = useSearchParams();
  const initialToken = searchParams.get('token') || '';

  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!token.trim()) {
      setError(t.auth.errors.invalidResetToken);
      return;
    }
    if (newPassword.length < 8 || !/\d/.test(newPassword)) {
      setError(t.auth.errors.weakPassword);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(t.auth.errors.passwordMismatch);
      return;
    }

    setLoading(true);
    const res = await authService.resetPassword(token, newPassword);
    setLoading(false);

    if (res.ok) {
      setDone(true);
    } else if (res.error?.code === 'RATE_LIMITED') {
      setError(t.auth.errors.rateLimited);
    } else if (res.error?.code === 'WEAK_PASSWORD') {
      setError(t.auth.errors.weakPassword);
    } else if (
      res.error?.code === 'API_UNAVAILABLE' ||
      res.error?.code === 'NETWORK_ERROR' ||
      res.error?.code === 'DATABASE_NOT_CONFIGURED'
    ) {
      setError(t.auth.errors.apiUnavailable);
    } else {
      setError(t.auth.errors.invalidResetToken);
    }
  };

  return (
    <AuthLayout>
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.auth.resetPasswordTitle}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.auth.resetPasswordSubtitle}
          </p>
        </div>

        {done ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
            <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.auth.resetCompleteTitle}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.auth.resetCompleteDesc}
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {!initialToken && (
              <Input
                label={t.auth.resetTokenLabel}
                type="text"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
              />
            )}
            <Input
              label={t.auth.newPasswordLabel}
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t.auth.passwordPlaceholder}
            />
            <Input
              label={t.auth.confirmPassword}
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder={t.auth.confirmPasswordPlaceholder}
            />
            {error && (
              <p className="text-xs text-rose-600 dark:text-rose-400" role="alert">
                {error}
              </p>
            )}
            <Button type="submit" fullWidth loading={loading}>
              {t.auth.resetPasswordButton}
            </Button>
          </form>
        )}

        <p className="text-sm text-slate-600 dark:text-slate-400 text-center">
          <Link to="/login" className="font-medium text-blue-600 dark:text-blue-400 hover:underline">
            {t.auth.backToLogin}
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}
