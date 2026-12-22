import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';

export function VerifyEmailPage() {
  const { t } = useLanguage();
  const { user, verifyEmail } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    const ok = await verifyEmail(code);
    setLoading(false);
    if (ok) {
      showToast(t.auth.verifiedSuccess, 'success');
      navigate('/dashboard');
    } else {
      setError(t.auth.errors.invalidCode);
    }
  };

  return (
    <AuthLayout>
      <div className="space-y-6">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400">
          <MailCheck className="h-5 w-5" />
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.auth.verifyTitle}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.auth.verifySubtitle}
            {user?.email ? ` (${user.email})` : ''}
          </p>
        </div>

        <p className="text-xs text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-lg px-3.5 py-2.5">
          {t.auth.verifyHint}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <Input
            label={t.auth.verifyCodeLabel}
            inputMode="numeric"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            placeholder="123456"
            className="font-mono tracking-[0.25em]"
            error={error}
          />
          <Button type="submit" fullWidth loading={loading}>
            {t.auth.verifyButton}
          </Button>
          <Button
            type="button"
            variant="ghost"
            fullWidth
            onClick={() => showToast(t.auth.resendSuccess, 'info')}
          >
            {t.auth.resendCode}
          </Button>
        </form>

        <p className="text-sm text-slate-600 dark:text-slate-400 text-center">
          <Link to="/dashboard" className="font-medium text-blue-600 dark:text-blue-400 hover:underline">
            {t.nav.openDashboard}
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}
