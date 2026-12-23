import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Smartphone } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { isGmailAddress } from '../../config/authPolicy';
import { useLanguage } from '../../hooks/useLanguage';
import { useAuth } from '../../hooks/useAuth';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';

export function LoginPage() {
  const { t } = useLanguage();
  const { login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!isGmailAddress(email)) {
      setError(t.auth.errors.gmailOnly);
      return;
    }
    if (password.length < 1) {
      setError(t.auth.errors.invalidCredentials);
      return;
    }
    setLoading(true);
    const result = await login(email, password);
    setLoading(false);
    if (result.ok) {
      navigate('/dashboard');
    } else if (result.errorCode === 'GMAIL_ONLY') {
      setError(t.auth.errors.gmailOnly);
    } else if (result.errorCode === 'RATE_LIMITED') {
      setError(t.auth.errors.rateLimited);
    } else if (result.errorCode === 'API_UNAVAILABLE' || result.errorCode === 'NETWORK_ERROR' || result.errorCode === 'DATABASE_NOT_CONFIGURED') {
      setError(t.auth.errors.apiUnavailable);
    } else {
      setError(t.auth.errors.invalidCredentials);
    }
  };

  return (
    <AuthLayout>
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.auth.loginTitle}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.auth.loginSubtitle}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <Input
            label={t.auth.email}
            type="email"
            name="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t.auth.emailPlaceholder}
          />

          <Input
            label={t.auth.password}
            type={showPassword ? 'text' : 'password'}
            name="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t.auth.passwordPlaceholder}
            trailingAction={
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            }
          />

          <div className="flex items-center justify-end text-xs">
            <Link
              to="/forgot-password"
              className="font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              {t.auth.forgotPasswordLink}
            </Link>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400" role="alert">
              {error}
            </p>
          )}

          <div className="pt-2">
            <Button type="submit" fullWidth loading={loading}>
              {t.auth.loginButton}
            </Button>
          </div>
        </form>

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          <Smartphone className="h-4 w-4 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <p>{t.auth.loginGmailOnlyNote}</p>
        </div>
      </div>
    </AuthLayout>
  );
}
