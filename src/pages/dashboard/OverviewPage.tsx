import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  CreditCard,
  Plus,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useAuth } from '../../hooks/useAuth';
import { isUnavailableApiError } from '../../services/apiClient';
import { deviceService } from '../../services/deviceService';
import { billingService } from '../../services/billingService';
import { formatDate, formatNumber, formatRelativeTime } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { StateLabel } from '../../components/ui/StateLabel';
import { EmptyState, SkeletonRow } from '../../components/ui/EmptyState';
import type { ActivityEvent, ManagedDevice, SubscriptionState } from '../../types';

type LoadState = 'loading' | 'ready' | 'unavailable' | 'networkError' | 'error';

function classifyError(code?: string): LoadState {
  if (code === 'NETWORK_ERROR') return 'networkError';
  if (isUnavailableApiError(code)) return 'unavailable';
  return 'error';
}

export function OverviewPage() {
  const { t, language, isRtl } = useLanguage();
  const { user } = useAuth();
  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const [devicesState, setDevicesState] = useState<LoadState>('loading');
  const [activities, setActivities] = useState<ActivityEvent[]>([]);
  const [activitiesState, setActivitiesState] = useState<LoadState>('loading');
  const [subscription, setSubscription] = useState<SubscriptionState | null>(null);
  const [subscriptionState, setSubscriptionState] = useState<LoadState>('loading');

  const ArrowIcon = isRtl ? ArrowLeft : ArrowRight;

  useEffect(() => {
    let active = true;

    Promise.allSettled([
      deviceService.listDevices(),
      deviceService.listActivities(),
      billingService.getSubscription(),
    ]).then(([devSettled, actSettled, subSettled]) => {
      if (!active) return;

      if (devSettled.status === 'fulfilled' && devSettled.value.ok && devSettled.value.data) {
        setDevices(devSettled.value.data);
        setDevicesState('ready');
      } else {
        setDevices([]);
        const code = devSettled.status === 'fulfilled' ? devSettled.value.error?.code : 'NETWORK_ERROR';
        setDevicesState(classifyError(code));
      }

      if (actSettled.status === 'fulfilled' && actSettled.value.ok && actSettled.value.data) {
        setActivities(actSettled.value.data);
        setActivitiesState('ready');
      } else {
        setActivities([]);
        const code = actSettled.status === 'fulfilled' ? actSettled.value.error?.code : 'NETWORK_ERROR';
        setActivitiesState(classifyError(code));
      }

      if (subSettled.status === 'fulfilled' && subSettled.value.ok && subSettled.value.data) {
        setSubscription(subSettled.value.data);
        setSubscriptionState('ready');
      } else {
        setSubscription(null);
        const code = subSettled.status === 'fulfilled' ? subSettled.value.error?.code : 'NETWORK_ERROR';
        setSubscriptionState(classifyError(code));
      }
    });

    return () => {
      active = false;
    };
  }, []);

  const devicesReady = devicesState === 'ready';
  const onlineCount = devices.filter((d) => d.status === 'online').length;
  const offlineCount = devices.filter((d) => d.status === 'offline').length;
  const awaitingCount = devices.reduce((acc, dev) => {
    const waiting = Object.values(dev.capabilities).filter(
      (c) => c.status === 'awaiting_permission'
    ).length;
    return acc + waiting;
  }, 0);

  const planName =
    subscription?.planId === 'free'
      ? t.landing.planFreeName
      : subscription?.planId === 'business'
      ? t.landing.planBusinessName
      : subscription?.planId === 'pro'
      ? t.landing.planProName
      : null;

  const planLimit =
    subscription?.planId === 'free'
      ? t.subscription.values.upTo3
      : subscription?.planId === 'business'
      ? t.subscription.values.upTo250
      : subscription?.planId === 'pro'
      ? t.subscription.values.upTo25
      : null;

  const stats = [
    { label: t.dashboard.totalDevices, value: devices.length },
    { label: t.dashboard.onlineDevices, value: onlineCount },
    { label: t.dashboard.offlineDevices, value: offlineCount },
    { label: t.dashboard.awaitingConsent, value: awaitingCount },
  ];

  const getEventTitle = (key: string) => {
    return t.activity.events[key as keyof typeof t.activity.events] || key;
  };

  const statusNoteFor = (state: LoadState) => {
    if (state === 'networkError') return t.common.networkErrorTitle;
    if (state === 'unavailable') return t.common.notAvailableYet;
    return t.common.loadErrorTitle;
  };

  return (
    <DashboardLayout pageTitle={t.dashboard.title}>
      <div className="space-y-6">
        {/* Page heading */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {t.dashboard.title}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.dashboard.subtitle}
            </p>
          </div>
          <Link to="/devices?action=pair">
            <Button>
              <Plus className="h-4 w-4 shrink-0" />
              <span>{t.dashboard.actionPairDevice}</span>
            </Button>
          </Link>
        </div>

        {/* KPI summary strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {stats.map((stat) => (
            <Card key={stat.label} padding="md" className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {stat.label}
              </p>
              <p className="text-3xl font-semibold tracking-tight text-slate-900 dark:text-white tabular-nums">
                {devicesReady ? formatNumber(stat.value, language) : '—'}
              </p>
              {devicesState !== 'loading' && devicesState !== 'ready' && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {statusNoteFor(devicesState)}
                </p>
              )}
            </Card>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Device connection status table */}
          <Card padding="none" className="lg:col-span-8 flex flex-col">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 px-6 py-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {t.dashboard.deviceStatusTitle}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {t.dashboard.deviceStatusSubtitle}
                </p>
              </div>
              <Link
                to="/devices"
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
              >
                <span>{t.dashboard.viewAllDevices}</span>
                <ArrowIcon className="h-3.5 w-3.5" />
              </Link>
            </div>

            {devicesState === 'loading' ? (
              <div>
                <SkeletonRow />
                <SkeletonRow />
                <SkeletonRow />
              </div>
            ) : devicesState !== 'ready' ? (
              <div className="p-6">
                <EmptyState
                  icon={Smartphone}
                  title={
                    devicesState === 'networkError'
                      ? t.common.networkErrorTitle
                      : devicesState === 'unavailable'
                      ? t.devices.backendUnavailableTitle
                      : t.common.loadErrorTitle
                  }
                  description={
                    devicesState === 'networkError'
                      ? t.common.networkErrorDesc
                      : devicesState === 'unavailable'
                      ? t.devices.backendUnavailableDesc
                      : t.common.loadErrorDesc
                  }
                />
              </div>
            ) : devices.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={Smartphone}
                  title={t.devices.emptyTitle}
                  description={t.devices.emptyDesc}
                  action={
                    <Link to="/devices?action=pair">
                      <Button size="sm">{t.devices.addDevice}</Button>
                    </Link>
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-6 text-start font-medium">{t.devices.columns.device}</th>
                      <th className="py-3 px-4 text-start font-medium">{t.devices.columns.status}</th>
                      <th className="py-3 px-4 text-start font-medium hidden sm:table-cell">
                        {t.devices.columns.android}
                      </th>
                      <th className="py-3 px-6 text-end font-medium">{t.devices.columns.lastSeen}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {devices.slice(0, 5).map((dev) => (
                      <tr
                        key={dev.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3.5 px-6">
                          <Link
                            to={`/devices/${dev.id}`}
                            className="font-medium text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
                          >
                            {dev.name}
                          </Link>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {dev.model} · {dev.ownerLabel}
                          </p>
                        </td>
                        <td className="py-3.5 px-4">
                          <StateLabel state={dev.status} />
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300 hidden sm:table-cell">
                          {dev.androidVersion}
                        </td>
                        <td className="py-3.5 px-6 text-end text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                          {formatRelativeTime(dev.lastConnectedAt, language)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* Right column: quick actions, account & subscription */}
          <div className="lg:col-span-4 space-y-6">
            <Card padding="md" className="space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                {t.dashboard.quickActionsTitle}
              </h2>
              <div className="grid grid-cols-1 gap-2">
                <Link
                  to="/devices?action=pair"
                  className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Plus className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    {t.dashboard.actionPairDevice}
                  </span>
                  <ArrowIcon className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  to="/activity"
                  className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Activity className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    {t.dashboard.actionReviewActivity}
                  </span>
                  <ArrowIcon className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  to="/security"
                  className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    {t.dashboard.actionSecuritySettings}
                  </span>
                  <ArrowIcon className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  to="/subscription"
                  className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <CreditCard className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    {t.dashboard.actionUpgradePlan}
                  </span>
                  <ArrowIcon className="h-3.5 w-3.5 text-slate-400" />
                </Link>
              </div>
            </Card>

            <Card padding="md" className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {t.dashboard.accountSummaryTitle}
                </h2>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {user?.fullName}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {user?.email} · {t.dashboard.androidAccountLabel}
                </p>
              </div>
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-1.5">
                {subscriptionState === 'ready' && subscription && planName ? (
                  <>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-500 dark:text-slate-400">
                        {t.dashboard.subscriptionSummaryTitle}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-white">{planName}</span>
                    </div>
                    {planLimit && (
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-500 dark:text-slate-400">
                          {t.dashboard.devicesLimitLabel}
                        </span>
                        <span className="text-slate-700 dark:text-slate-300">{planLimit}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-500 dark:text-slate-400">
                        {t.subscription.renewsOn}
                      </span>
                      <span className="text-slate-700 dark:text-slate-300 tabular-nums">
                        {formatDate(subscription.renewsAt, language)}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500 dark:text-slate-400">
                      {t.dashboard.subscriptionSummaryTitle}
                    </span>
                    <span className="text-slate-600 dark:text-slate-400">
                      {subscriptionState === 'loading' ? '—' : statusNoteFor(subscriptionState)}
                    </span>
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <Link to="/settings" className="flex-1">
                  <Button variant="outline" size="sm" fullWidth>
                    {t.dashboard.manageAccount}
                  </Button>
                </Link>
                <Link to="/subscription" className="flex-1">
                  <Button variant="ghost" size="sm" fullWidth>
                    {t.dashboard.manageSubscription}
                  </Button>
                </Link>
              </div>
            </Card>
          </div>
        </div>

        {/* Recent activity */}
        <Card padding="none">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 px-6 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {t.dashboard.recentActivityTitle}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t.dashboard.recentActivitySubtitle}
              </p>
            </div>
            <Link
              to="/activity"
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
            >
              <span>{t.dashboard.viewAllActivity}</span>
              <ArrowIcon className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {activitiesState === 'loading' ? (
              <>
                <SkeletonRow />
                <SkeletonRow />
              </>
            ) : activitiesState !== 'ready' ? (
              <div className="p-6">
                <EmptyState
                  icon={Activity}
                  title={
                    activitiesState === 'networkError'
                      ? t.common.networkErrorTitle
                      : activitiesState === 'unavailable'
                      ? t.activity.backendUnavailableTitle
                      : t.common.loadErrorTitle
                  }
                  description={
                    activitiesState === 'networkError'
                      ? t.common.networkErrorDesc
                      : activitiesState === 'unavailable'
                      ? t.activity.backendUnavailableDesc
                      : t.common.loadErrorDesc
                  }
                />
              </div>
            ) : activities.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={Activity}
                  title={t.activity.noEventsTitle}
                  description={t.activity.noEventsDesc}
                />
              </div>
            ) : (
              activities.slice(0, 5).map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-6 py-3.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {getEventTitle(ev.titleKey)}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      {ev.deviceName ? `${ev.deviceName} · ` : ''}
                      {ev.detailText} · {ev.actor}
                    </p>
                  </div>
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                    {formatRelativeTime(ev.timestamp, language)}
                  </span>
                </div>
              ))
            )}
          </div>
        </Card>
      </div>
    </DashboardLayout>
  );
}
