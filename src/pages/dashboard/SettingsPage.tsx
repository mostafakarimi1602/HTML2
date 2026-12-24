import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ShieldAlert, Smartphone } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useTheme } from '../../hooks/useTheme';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { authService } from '../../services/authService';
import { deviceService } from '../../services/deviceService';
import { formatNumber, formatRelativeTime } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { LanguageSwitcher } from '../../components/ui/LanguageSwitcher';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import type { ActiveSessionItem } from '../../types';

export function SettingsPage() {
  const { t, language } = useLanguage();
  const { theme } = useTheme();
  const { user, updateProfile, deleteAccount } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState(user?.fullName || '');
  const [organization, setOrganization] = useState(user?.organizationName || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [pwError, setPwError] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  const [deviceCount, setDeviceCount] = useState<number | null>(null);
  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let active = true;
    deviceService.listDevices().then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        setDeviceCount(res.data.length);
      } else {
        setDeviceCount(null);
      }
    });
    authService.getActiveSessions().then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        setSessions(res.data);
        setSessionsError(null);
      } else {
        setSessions([]);
        setSessionsError(res.error?.code || 'API_UNAVAILABLE');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleProfileSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) return;
    setSavingProfile(true);
    const ok = await updateProfile({
      fullName,
      organizationName: organization,
    });
    setSavingProfile(false);
    if (ok) {
      showToast(t.settings.profileUpdated, 'success');
    } else {
      showToast(t.auth.errors.apiUnavailable, 'error');
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwError('');
    if (newPassword.length < 8 || !/\d/.test(newPassword)) {
      setPwError(t.auth.errors.weakPassword);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwError(t.auth.errors.passwordMismatch);
      return;
    }
    setSavingPw(true);
    const pwRes = await authService.changePassword(currentPassword, newPassword);
    setSavingPw(false);
    if (!pwRes.ok) {
      if (pwRes.error?.code === 'WEAK_PASSWORD') {
        setPwError(t.auth.errors.weakPassword);
      } else if (pwRes.error?.code === 'INVALID_CREDENTIALS') {
        setPwError(t.auth.errors.invalidCurrentPassword);
      } else {
        setPwError(t.auth.errors.apiUnavailable);
      }
      return;
    }
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    showToast(t.settings.passwordUpdated, 'success');
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText.trim() !== 'DELETE') {
      setDeleteError(t.settings.deleteConfirmMismatch);
      return;
    }
    setDeleting(true);
    const deleted = await deleteAccount();
    setDeleting(false);
    if (!deleted) {
      setDeleteError(t.auth.errors.apiUnavailable);
      return;
    }
    showToast(t.settings.accountDeletedToast, 'info');
    navigate('/');
  };

  return (
    <DashboardLayout pageTitle={t.settings.title}>
      <div className="space-y-6 max-w-4xl">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.settings.title}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.settings.subtitle}
          </p>
        </div>

        {/* Personal information */}
        <Card padding="lg">
          <form onSubmit={handleProfileSubmit} className="space-y-5">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {t.settings.profileTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.settings.profileSubtitle}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label={t.auth.fullName}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
              <Input
                label={t.auth.email}
                value={user?.email || ''}
                disabled
                className="opacity-70 cursor-not-allowed"
              />
              <div className="sm:col-span-2">
                <Input
                  label={t.settings.organizationLabel}
                  value={organization}
                  onChange={(e) => setOrganization(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="submit" loading={savingProfile}>
                {t.common.save}
              </Button>
            </div>
          </form>
        </Card>

        {/* Change password */}
        <Card padding="lg">
          <form onSubmit={handlePasswordSubmit} className="space-y-5" noValidate>
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {t.settings.passwordTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.settings.passwordSubtitle}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Input
                label={t.settings.currentPassword}
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
              <Input
                label={t.settings.newPassword}
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <Input
                label={t.settings.confirmNewPassword}
                type="password"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
              />
            </div>
            {pwError && (
              <p className="text-xs text-rose-600 dark:text-rose-400" role="alert">
                {pwError}
              </p>
            )}
            <div className="flex justify-end">
              <Button type="submit" variant="outline" loading={savingPw}>
                {t.settings.updatePasswordBtn}
              </Button>
            </div>
          </form>
        </Card>

        {/* Language & Theme */}
        <Card padding="lg" className="space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.settings.appearanceTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t.settings.appearanceSubtitle}
            </p>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between gap-4 py-4">
              <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                {t.settings.languageLabel}
              </span>
              <LanguageSwitcher />
            </div>
            <div className="flex items-center justify-between gap-4 py-4">
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {t.settings.themeLabel}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {theme === 'dark' ? t.common.darkMode : t.common.lightMode}
                </p>
              </div>
              <ThemeToggle />
            </div>
          </div>
        </Card>

        {/* Connected devices & active sessions summary */}
        <Card padding="lg" className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {t.settings.connectedDevicesTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.settings.connectedDevicesDesc}
              </p>
            </div>
            <Link to="/devices">
              <Button variant="outline" size="sm">
                <Smartphone className="h-4 w-4" />
                <span>
                  {deviceCount !== null
                    ? `${formatNumber(deviceCount, language)} · ${t.nav.devices}`
                    : t.nav.devices}
                </span>
              </Button>
            </Link>
          </div>
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {t.security.sessionsTitle}
            </p>
            {sessionsError ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {sessionsError === 'NETWORK_ERROR'
                  ? t.common.networkErrorDesc
                  : t.security.sessionsLoadError}
              </p>
            ) : sessions.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.security.sessionsEmpty}
              </p>
            ) : (
              sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400"
                >
                  <span>
                    {s.deviceLabel} · {s.browser}
                  </span>
                  <span className="tabular-nums">{formatRelativeTime(s.lastActiveAt, language)}</span>
                </div>
              ))
            )}
          </div>
        </Card>

        {/* Danger zone */}
        <Card padding="lg" className="border-rose-200 dark:border-rose-900/50 space-y-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {t.settings.dangerZoneTitle}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {t.settings.dangerZoneDesc}
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              variant="danger"
              onClick={() => {
                setDeleteConfirmText('');
                setDeleteError('');
                setDeleteOpen(true);
              }}
            >
              {t.settings.deleteAccountBtn}
            </Button>
          </div>
        </Card>
      </div>

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={t.settings.deleteModalTitle}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {t.settings.deleteModalDesc}
          </p>
          <Input
            value={deleteConfirmText}
            onChange={(e) => {
              setDeleteConfirmText(e.target.value);
              if (deleteError) setDeleteError('');
            }}
            placeholder={t.settings.deleteConfirmPlaceholder}
            error={deleteError}
          />
          <div className="flex justify-end gap-2.5 pt-2">
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button variant="danger" loading={deleting} onClick={handleDeleteAccount}>
              {t.settings.deleteAccountBtn}
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardLayout>
  );
}
