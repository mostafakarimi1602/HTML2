import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { isGmailAddress } from '../../config/authPolicy';
import { useLanguage } from '../../hooks/useLanguage';
import { authService } from '../../services/authService';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';

export function ForgotPasswordPage() {
  const { t } = useLanguage();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!isGmailAddress(email)) {
      setError(t.auth.errors.gmailOnly);
      return;
    }
    setLoading(true);
    const res = await authService.requestPasswordReset(email);
    setLoading(false);
    if (res.ok) {
      setSent(true);
    } else if (res.error?.code === 'RATE_LIMITED') {
      setError(t.auth.errors.rateLimited);
    } else if (
      res.error?.code === 'API_UNAVAILABLE' ||
      res.error?.code === 'NETWORK_ERROR' ||
      res.error?.code === 'DATABASE_NOT_CONFIGURED'
    ) {
      setError(t.auth.errors.apiUnavailable);
    } else {
      setError(t.auth.errors.gmailOnly);
    }
  };

  return (
    <AuthLayout>
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.auth.forgotTitle}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.auth.forgotSubtitle}
          </p>
        </div>

        {sent ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-3">
            <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.auth.resetSentTitle}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.auth.resetSentDesc}
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <Input
              label={t.auth.email}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t.auth.emailPlaceholder}
              error={error}
            />
            <Button type="submit" fullWidth loading={loading}>
              {t.auth.sendResetButton}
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
