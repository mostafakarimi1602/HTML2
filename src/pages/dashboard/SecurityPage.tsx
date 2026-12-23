import { useEffect, useState } from 'react';
import { Cloud, Database, HardDrive, Lock, Radio, ShieldCheck, KeyRound, FileCheck2 } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { APP_CONFIG } from '../../config/app';
import { useLanguage } from '../../hooks/useLanguage';
import { useAuth } from '../../hooks/useAuth';
import { useToast } from '../../hooks/useToast';
import { authService } from '../../services/authService';
import { deviceService } from '../../services/deviceService';
import { formatRelativeTime } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import type { ActiveSessionItem } from '../../types';

export function SecurityPage() {
  const { t, language } = useLanguage();
  const { user, updateProfile } = useAuth();
  const { showToast } = useToast();

  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);

  useEffect(() => {
    authService.getActiveSessions().then((res) => {
      if (res.ok && res.data) setSessions(res.data);
    });
  }, []);

  const handleRevoke = async (sessionId: string) => {
    const res = await authService.revokeSession(sessionId);
    if (res.ok && res.data) {
      setSessions(res.data);
      deviceService.logAccountEvent(
        'sessionRevoked',
        `Revoked session ${sessionId}`,
        'security',
        user?.fullName || 'Workspace Owner'
      );
      showToast(t.security.revokeSuccess, 'info');
    }
  };

  const handleToggle2FA = async () => {
    if (!user) return;
    const next = !user.twoFactorEnabled;
    const ok = await updateProfile({
      fullName: user.fullName,
      organizationName: user.organizationName,
      twoFactorEnabled: next,
    });
    if (ok) {
      showToast(next ? t.security.twoFactorToggleOn : t.security.twoFactorToggleOff, 'success');
    } else {
      showToast(t.auth.errors.apiUnavailable, 'error');
    }
  };

  const posture = [
    { icon: ShieldCheck, title: t.security.posture1Title, desc: t.security.posture1Desc },
    { icon: Lock, title: t.security.posture2Title, desc: t.security.posture2Desc },
    { icon: KeyRound, title: t.security.posture3Title, desc: t.security.posture3Desc },
    { icon: FileCheck2, title: t.security.posture4Title, desc: t.security.posture4Desc },
  ];

  const infra = [
    { icon: Cloud, name: APP_CONFIG.cloudflarePlan.compute, role: 'REST API & Static Assets' },
    { icon: Database, name: APP_CONFIG.cloudflarePlan.database, role: 'Accounts, devices & audit logs' },
    { icon: HardDrive, name: APP_CONFIG.cloudflarePlan.storage, role: 'Authorized files & shared media' },
    { icon: Radio, name: APP_CONFIG.cloudflarePlan.realtime, role: 'Signed presence & WebSocket relay' },
  ];

  return (
    <DashboardLayout pageTitle={t.security.title}>
      <div className="space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
            {t.security.title}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t.security.subtitle}
          </p>
        </div>

        <Card padding="lg" className="space-y-5">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            {t.security.postureTitle}
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {posture.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="flex items-start gap-3">
                  <Icon className="h-4 w-4 shrink-0 mt-1 text-blue-600 dark:text-blue-400" />
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {item.title}
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card padding="lg" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 max-w-xl">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.security.twoFactorTitle}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.security.twoFactorDesc}
            </p>
          </div>
          <Button
            variant={user?.twoFactorEnabled ? 'outline' : 'primary'}
            size="sm"
            onClick={handleToggle2FA}
          >
            {user?.twoFactorEnabled ? t.security.twoFactorToggleOn : t.security.twoFactorToggleOff}
          </Button>
        </Card>

        <Card padding="none">
          <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.security.sessionsTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t.security.sessionsSubtitle}
            </p>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {sessions.map((sess) => (
              <div
                key={sess.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 py-4"
              >
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-slate-900 dark:text-white">
                    {sess.deviceLabel}
                    {sess.isCurrent && (
                      <span className="ms-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                        · {t.security.currentSessionLabel}
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {sess.browser} · {sess.locationLabel} ·{' '}
                    <span className="font-mono">{sess.ipMasked}</span> ·{' '}
                    {formatRelativeTime(sess.lastActiveAt, language)}
                  </p>
                </div>
                {!sess.isCurrent && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleRevoke(sess.id)}
                  >
                    {t.security.revokeBtn}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>

        <Card padding="lg" className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t.security.backendTitle}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.security.backendSubtitle}
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-1">
            {infra.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.name}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 p-4 space-y-2"
                >
                  <Icon className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">{item.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">{item.role}</p>
                </div>
              );
            })}
          </div>
        </Card>
      </div>
    </DashboardLayout>
  );
}
