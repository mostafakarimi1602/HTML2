import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Battery,
  BatteryCharging,
  Plus,
  Search,
  ServerOff,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useToast } from '../../hooks/useToast';
import { isUnavailableApiError } from '../../services/apiClient';
import { deviceService } from '../../services/deviceService';
import { formatNumber, formatRelativeTime } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { StateLabel } from '../../components/ui/StateLabel';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, SkeletonRow } from '../../components/ui/EmptyState';
import type { ManagedDevice } from '../../types';

type LoadState = 'loading' | 'ready' | 'unavailable' | 'networkError' | 'error';

export function DevicesPage() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const [devices, setDevices] = useState<ManagedDevice[]>([]);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'offline'>('all');

  const [pairOpen, setPairOpen] = useState(searchParams.get('action') === 'pair');
  const [deviceToRemove, setDeviceToRemove] = useState<ManagedDevice | null>(null);
  const [removing, setRemoving] = useState(false);

  const loadDevices = async () => {
    setLoadState('loading');
    const res = await deviceService.listDevices();
    if (res.ok && res.data) {
      setDevices(res.data);
      setLoadState('ready');
    } else {
      setDevices([]);
      if (res.error?.code === 'NETWORK_ERROR') {
        setLoadState('networkError');
      } else if (isUnavailableApiError(res.error?.code)) {
        setLoadState('unavailable');
      } else {
        setLoadState('error');
      }
    }
  };

  useEffect(() => {
    loadDevices();
  }, []);

  const openPairModal = () => {
    setPairOpen(true);
  };

  const closePairModal = () => {
    setPairOpen(false);
    if (searchParams.get('action') === 'pair') {
      searchParams.delete('action');
      setSearchParams(searchParams, { replace: true });
    }
  };

  const confirmRemove = async () => {
    if (!deviceToRemove) return;
    setRemoving(true);
    const res = await deviceService.removeDevice(deviceToRemove.id);
    setRemoving(false);
    if (res.ok && res.data) {
      setDevices(res.data);
      showToast(t.devices.removeSuccess, 'info');
    } else {
      showToast(t.devices.removeFailed, 'error');
    }
    setDeviceToRemove(null);
  };

  const filtered = devices.filter((d) => {
    const matchesStatus = statusFilter === 'all' || d.status === statusFilter;
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      d.name.toLowerCase().includes(q) ||
      d.model.toLowerCase().includes(q) ||
      d.ownerLabel.toLowerCase().includes(q) ||
      d.androidVersion.toLowerCase().includes(q);
    return matchesStatus && matchesQuery;
  });

  return (
    <DashboardLayout pageTitle={t.devices.title}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
              {t.devices.title}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {t.devices.subtitle}
            </p>
          </div>
          <Button onClick={openPairModal}>
            <Plus className="h-4 w-4 shrink-0" />
            <span>{t.devices.addDevice}</span>
          </Button>
        </div>

        {/* Search & status filter bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none h-4 w-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={loadState !== 'ready'}
              placeholder={t.devices.searchPlaceholder}
              className="w-full h-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 ps-9 pe-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 disabled:opacity-60"
            />
          </div>

          <div className="inline-flex self-start items-center rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 p-1">
            {(['all', 'online', 'offline'] as const).map((status) => (
              <button
                key={status}
                type="button"
                disabled={loadState !== 'ready'}
                onClick={() => setStatusFilter(status)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors disabled:opacity-60 ${
                  statusFilter === status
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {status === 'all'
                  ? t.devices.filterAll
                  : status === 'online'
                  ? t.devices.filterOnline
                  : t.devices.filterOffline}
              </button>
            ))}
          </div>
        </div>

        {/* Device table or honest states */}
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
                    ? t.devices.backendUnavailableTitle
                    : t.common.loadErrorTitle
                }
                description={
                  loadState === 'networkError'
                    ? t.common.networkErrorDesc
                    : loadState === 'unavailable'
                    ? t.devices.backendUnavailableDesc
                    : t.common.loadErrorDesc
                }
                action={
                  <Button variant="outline" size="sm" onClick={loadDevices}>
                    {t.common.retry}
                  </Button>
                }
              />
            </div>
          ) : devices.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={Smartphone}
                title={t.devices.emptyTitle}
                description={t.devices.emptyDesc}
                action={
                  <Button onClick={openPairModal}>
                    <Plus className="h-4 w-4 shrink-0" />
                    <span>{t.devices.addDevice}</span>
                  </Button>
                }
              />
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-8">
              <EmptyState
                icon={Search}
                title={t.devices.filteredEmptyTitle}
                description={t.devices.filteredEmptyDesc}
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery('');
                      setStatusFilter('all');
                    }}
                  >
                    {t.devices.clearFilters}
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-3.5 px-6 text-start font-medium">{t.devices.columns.device}</th>
                    <th className="py-3.5 px-4 text-start font-medium hidden md:table-cell">
                      {t.devices.columns.model}
                    </th>
                    <th className="py-3.5 px-4 text-start font-medium hidden sm:table-cell">
                      {t.devices.columns.android}
                    </th>
                    <th className="py-3.5 px-4 text-start font-medium">{t.devices.columns.status}</th>
                    <th className="py-3.5 px-4 text-start font-medium hidden lg:table-cell">
                      {t.devices.columns.battery}
                    </th>
                    <th className="py-3.5 px-4 text-start font-medium hidden xl:table-cell">
                      {t.devices.columns.lastSeen}
                    </th>
                    <th className="py-3.5 px-6 text-end font-medium">{t.devices.columns.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {filtered.map((dev) => (
                    <tr
                      key={dev.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-4 px-6">
                        <div className="flex items-center gap-3">
                          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                            <Smartphone className="h-4 w-4" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <Link
                              to={`/devices/${dev.id}`}
                              className="font-medium text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 transition-colors block truncate"
                            >
                              {dev.name}
                            </Link>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {dev.ownerLabel}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-4 px-4 text-slate-700 dark:text-slate-300 hidden md:table-cell">
                        {dev.model}
                      </td>
                      <td className="py-4 px-4 text-slate-700 dark:text-slate-300 hidden sm:table-cell">
                        {dev.androidVersion}
                      </td>
                      <td className="py-4 px-4">
                        <StateLabel state={dev.status} />
                      </td>
                      <td className="py-4 px-4 hidden lg:table-cell">
                        {dev.batteryLevel !== null ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                            {dev.isCharging ? (
                              <BatteryCharging className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Battery className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                            )}
                            <span>{formatNumber(dev.batteryLevel, language)}%</span>
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400 dark:text-slate-500">
                            {t.devices.batteryUnavailable}
                          </span>
                        )}
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap hidden xl:table-cell">
                        {formatRelativeTime(dev.lastConnectedAt, language)}
                      </td>
                      <td className="py-4 px-6">
                        <div className="flex items-center justify-end gap-2">
                          <Link to={`/devices/${dev.id}`}>
                            <Button variant="outline" size="sm">
                              {t.common.viewDetails}
                            </Button>
                          </Link>
                          <button
                            type="button"
                            onClick={() => setDeviceToRemove(dev)}
                            aria-label={t.devices.removeDevice}
                            title={t.devices.removeDevice}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10 dark:hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* Pairing unavailable notice modal */}
      <Modal
        open={pairOpen}
        onClose={closePairModal}
        title={t.devices.pairModalTitle}
        subtitle={t.devices.pairModalSubtitle}
        maxWidth="md"
      >
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-2">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              {t.devices.pairingUnavailableTitle}
            </p>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.devices.pairingUnavailableDesc}
            </p>
          </div>

          <div className="space-y-2 text-xs text-slate-600 dark:text-slate-400">
            <p className="font-semibold text-slate-800 dark:text-slate-200">
              {t.devices.pairingStepsTitle}
            </p>
            <ol className="list-decimal list-inside space-y-1 leading-relaxed">
              <li>{t.devices.pairingStep1}</li>
              <li>{t.devices.pairingStep2}</li>
              <li>{t.devices.pairingStep3}</li>
            </ol>
          </div>

          <div className="flex justify-end pt-1">
            <Button variant="outline" onClick={closePairModal}>
              {t.common.close}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Remove confirmation modal */}
      <Modal
        open={Boolean(deviceToRemove)}
        onClose={() => setDeviceToRemove(null)}
        title={t.devices.removeModalTitle}
        maxWidth="sm"
      >
        <div className="space-y-5">
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {t.devices.removeModalDesc}
          </p>
          {deviceToRemove && (
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              {deviceToRemove.name} · {deviceToRemove.model}
            </p>
          )}
          <div className="flex justify-end gap-2.5">
            <Button variant="outline" onClick={() => setDeviceToRemove(null)}>
              {t.common.cancel}
            </Button>
            <Button variant="danger" loading={removing} onClick={confirmRemove}>
              {t.common.remove}
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardLayout>
  );
}
