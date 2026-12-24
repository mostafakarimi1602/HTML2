import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Download, Search, ServerOff } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useToast } from '../../hooks/useToast';
import { isUnavailableApiError } from '../../services/apiClient';
import { deviceService } from '../../services/deviceService';
import { formatDateTime } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonRow } from '../../components/ui/EmptyState';
import type { ActivityEvent } from '../../types';

type LoadState = 'loading' | 'ready' | 'unavailable' | 'networkError' | 'error';

export function ActivityPage() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();

  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('all');
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadActivities = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoadState('loading');
    try {
      const res = await deviceService.listActivities();
      if (!mountedRef.current) return;
      if (res.ok && res.data) {
        setEvents(res.data);
        setLoadState('ready');
      } else {
        setEvents([]);
        if (res.error?.code === 'NETWORK_ERROR') {
          setLoadState('networkError');
        } else if (isUnavailableApiError(res.error?.code)) {
          setLoadState('unavailable');
        } else {
          setLoadState('error');
        }
      }
    } catch {
      if (!mountedRef.current) return;
      setEvents([]);
      setLoadState('error');
    } finally {
      loadingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void loadActivities();
  }, [loadActivities]);

  const filtered = events.filter((ev) => {
    const catMatch = category === 'all' || ev.category === category;
    const q = query.trim().toLowerCase();
    const titleText = (t.activity.events[ev.titleKey as keyof typeof t.activity.events] || ev.titleKey).toLowerCase();
    const qMatch =
      !q ||
      titleText.includes(q) ||
      ev.detailText.toLowerCase().includes(q) ||
      (ev.deviceName || '').toLowerCase().includes(q) ||
      ev.actor.toLowerCase().includes(q);
    return catMatch && qMatch;
  });

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexacontrol-audit-log-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(t.activity.exportedToast, 'success');
  };

  return (
    <DashboardLayout pageTitle={t.activity.title}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {t.activity.title}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.activity.subtitle}
            </p>
          </div>
          <Button
            variant="outline"
            onClick={handleExport}
            disabled={loadState !== 'ready' || filtered.length === 0}
          >
            <Download className="h-4 w-4 shrink-0" />
            <span>{t.common.exportJson}</span>
          </Button>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none h-4 w-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="search"
              value={query}
              disabled={loadState !== 'ready'}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.activity.searchPlaceholder}
              className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 ps-9 pe-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 disabled:opacity-60"
            />
          </div>

          <select
            value={category}
            disabled={loadState !== 'ready'}
            onChange={(e) => setCategory(e.target.value)}
            aria-label={t.common.filter}
            className="h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 disabled:opacity-60"
          >
            <option value="all">{t.activity.allCategories}</option>
            {(Object.keys(t.activity.categories) as Array<keyof typeof t.activity.categories>).map(
              (key) => (
                <option key={key} value={key}>
                  {t.activity.categories[key]}
                </option>
              )
            )}
          </select>
        </div>

        <Card padding="none">
          {loadState === 'loading' ? (
            <div>
              <SkeletonRow />
              <SkeletonRow />
              <SkeletonRow />
            </div>
          ) : loadState !== 'ready' ? (
            <div className="p-8">
              <EmptyState
                icon={ServerOff}
                title={
                  loadState === 'networkError'
                    ? t.common.networkErrorTitle
                    : loadState === 'unavailable'
                    ? t.activity.backendUnavailableTitle
                    : t.common.loadErrorTitle
                }
                description={
                  loadState === 'networkError'
                    ? t.common.networkErrorDesc
                    : loadState === 'unavailable'
                    ? t.activity.backendUnavailableDesc
                    : t.common.loadErrorDesc
                }
                action={
                  <Button variant="outline" size="sm" onClick={loadActivities}>
                    {t.common.retry}
                  </Button>
                }
              />
            </div>
          ) : events.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={Activity}
                title={t.activity.noEventsTitle}
                description={t.activity.noEventsDesc}
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={Activity}
                title={t.activity.emptyTitle}
                description={t.activity.emptyDesc}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-3.5 px-6 text-start font-medium">{t.activity.columns.event}</th>
                    <th className="py-3.5 px-4 text-start font-medium hidden md:table-cell">
                      {t.activity.columns.device}
                    </th>
                    <th className="py-3.5 px-4 text-start font-medium hidden sm:table-cell">
                      {t.activity.columns.category}
                    </th>
                    <th className="py-3.5 px-4 text-start font-medium hidden lg:table-cell">
                      {t.activity.columns.actor}
                    </th>
                    <th className="py-3.5 px-6 text-end font-medium">{t.activity.columns.time}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filtered.map((ev) => (
                    <tr
                      key={ev.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-3.5 px-6">
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {t.activity.events[ev.titleKey as keyof typeof t.activity.events] ||
                            ev.titleKey}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {ev.detailText}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-slate-600 dark:text-slate-300 hidden md:table-cell">
                        {ev.deviceName || t.common.none}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-400 hidden sm:table-cell">
                        {t.activity.categories[ev.category]}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300 hidden lg:table-cell">
                        {ev.actor}
                      </td>
                      <td className="py-3.5 px-6 text-end text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                        {formatDateTime(ev.timestamp, language)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </DashboardLayout>
  );
}
