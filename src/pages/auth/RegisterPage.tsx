import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { AuthLayout } from '../../layouts/AuthLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useAuth } from '../../hooks/useAuth';
import { Input } from '../../components/ui/Input';
import { Button } from '../../components/ui/Button';

export function RegisterPage() {
  const { t } = useLanguage();
  const { register } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (fullName.trim().length < 2) errs.fullName = t.auth.errors.requiredName;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = t.auth.errors.invalidEmail;
    if (password.length < 8 || !/\d/.test(password)) errs.password = t.auth.errors.weakPassword;
    if (password !== confirmPassword) errs.confirmPassword = t.auth.errors.passwordMismatch;
    if (!acceptTerms) errs.terms = t.auth.errors.termsRequired;

    setErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setLoading(true);
    const ok = await register(fullName, email, password);
    setLoading(false);
    if (ok) {
      navigate('/verify-email');
    }
  };

  return (
    <AuthLayout>
      <div className="space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.auth.registerTitle}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.auth.registerSubtitle}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <Input
            label={t.auth.fullName}
            name="fullName"
            autoComplete="name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder={t.auth.fullNamePlaceholder}
            error={errors.fullName}
          />

          <Input
            label={t.auth.email}
            type="email"
            name="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t.auth.emailPlaceholder}
            error={errors.email}
          />

          <Input
            label={t.auth.password}
            type={showPassword ? 'text' : 'password'}
            name="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t.auth.passwordPlaceholder}
            error={errors.password}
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

          <Input
            label={t.auth.confirmPassword}
            type={showPassword ? 'text' : 'password'}
            name="confirmPassword"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder={t.auth.confirmPasswordPlaceholder}
            error={errors.confirmPassword}
          />

          <div className="space-y-1">
            <label className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300 cursor-pointer leading-relaxed">
              <input
                type="checkbox"
                checked={acceptTerms}
                onChange={(e) => setAcceptTerms(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 dark:border-slate-700 text-blue-600 focus:ring-blue-600"
              />
              <span>
                {t.auth.acceptTermsPrefix}{' '}
                <Link to="/#security" className="text-blue-600 dark:text-blue-400 hover:underline">
                  {t.auth.termsLink}
                </Link>{' '}
                {t.auth.andText}{' '}
                <Link to="/#security" className="text-blue-600 dark:text-blue-400 hover:underline">
                  {t.auth.privacyLink}
                </Link>
              </span>
            </label>
            {errors.terms && (
              <p className="text-xs text-rose-600 dark:text-rose-400" role="alert">
                {errors.terms}
              </p>
            )}
          </div>

          <Button type="submit" fullWidth loading={loading} className="mt-2">
            {t.auth.registerButton}
          </Button>
        </form>

        <p className="text-sm text-slate-600 dark:text-slate-400 text-center">
          {t.auth.haveAccount}{' '}
          <Link to="/login" className="font-medium text-blue-600 dark:text-blue-400 hover:underline">
            {t.nav.login}
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}
