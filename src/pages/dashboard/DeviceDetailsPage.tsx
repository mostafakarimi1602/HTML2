import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Camera,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  MapPin,
  MessageSquare,
  MonitorSmartphone,
  ServerOff,
  ShieldAlert,
  SlidersHorizontal,
  Smartphone,
  Users,
  WifiOff,
  Wifi,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useToast } from '../../hooks/useToast';
import { isUnavailableApiError } from '../../services/apiClient';
import { deviceService } from '../../services/deviceService';
import { formatDateTime, formatNumber } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { StateLabel } from '../../components/ui/StateLabel';
import { EmptyState, SkeletonRow } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import type { DeviceCapabilityKey, ManagedDevice } from '../../types';

const TAB_ORDER: { key: DeviceCapabilityKey; icon: typeof Smartphone }[] = [
  { key: 'overview', icon: Smartphone },
  { key: 'screenMirroring', icon: MonitorSmartphone },
  { key: 'location', icon: MapPin },
  { key: 'camera', icon: Camera },
  { key: 'contacts', icon: Users },
  { key: 'sms', icon: MessageSquare },
  { key: 'gallery', icon: ImageIcon },
  { key: 'files', icon: FolderOpen },
  { key: 'appNotifications', icon: Bell },
  { key: 'connectionSettings', icon: SlidersHorizontal },
];

type ModifiableCapability = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;
type LoadState = 'loading' | 'ready' | 'unavailable' | 'networkError' | 'error';

export function DeviceDetailsPage() {
  const { deviceId } = useParams<{ deviceId: string }>();
  const navigate = useNavigate();
  const { t, language, isRtl } = useLanguage();
  const { showToast } = useToast();

  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [activeTab, setActiveTab] = useState<DeviceCapabilityKey>('overview');
  const [removeOpen, setRemoveOpen] = useState(false);

  const [requirePrompt, setRequirePrompt] = useState(true);
  const [persistentNotif, setPersistentNotif] = useState(true);

  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  useEffect(() => {
    if (!deviceId) return;
    let active = true;
    setLoadState('loading');
    deviceService.getDevice(deviceId).then((res) => {
      if (!active) return;
      if (res.ok && res.data) {
        setDevice(res.data);
        setRequirePrompt(res.data.consentPolicy.requirePromptPerSession);
        setPersistentNotif(res.data.consentPolicy.showPersistentNotification);
        setLoadState('ready');
      } else {
        setDevice(null);
        if (res.error?.code === 'NETWORK_ERROR') {
          setLoadState('networkError');
        } else if (isUnavailableApiError(res.error?.code)) {
          setLoadState('unavailable');
        } else {
          setLoadState('error');
        }
      }
    });
    return () => {
      active = false;
    };
  }, [deviceId]);

  const handleToggleConnection = async () => {
    if (!device) return;
    const nextStatus = device.status === 'online' ? 'offline' : 'online';
    const res = await deviceService.setConnectionStatus(device.id, nextStatus);
    if (res.ok && res.data) {
      setDevice(res.data);
      showToast(
        nextStatus === 'offline'
          ? t.deviceDetails.disconnectSuccess
          : t.deviceDetails.reconnectSuccess,
        'info'
      );
    } else {
      showToast(t.common.actionFailed, 'error');
    }
  };

  const handleToggleConsent = async (cap: ModifiableCapability, grant: boolean) => {
    if (!device) return;
    const res = await deviceService.toggleCapabilityConsent(device.id, cap, grant);
    if (res.ok && res.data) {
      setDevice(res.data);
      showToast(
        grant ? t.deviceDetails.consentRequestedToast : t.deviceDetails.consentRevokedToast,
        grant ? 'success' : 'info'
      );
    } else {
      showToast(t.common.actionFailed, 'error');
    }
  };

  const handleSavePolicy = async () => {
    if (!device) return;
    const res = await deviceService.updateConsentPolicy(device.id, {
      requirePromptPerSession: requirePrompt,
      showPersistentNotification: persistentNotif,
    });
    if (res.ok && res.data) {
      setDevice(res.data);
      showToast(t.deviceDetails.policies.policySaved, 'success');
    } else {
      showToast(t.common.actionFailed, 'error');
    }
  };

  const handleRemoveDevice = async () => {
    if (!device) return;
    const res = await deviceService.removeDevice(device.id);
    if (res.ok) {
      showToast(t.devices.removeSuccess, 'info');
      navigate('/devices');
    } else {
      showToast(t.devices.removeFailed, 'error');
      setRemoveOpen(false);
    }
  };

  if (loadState === 'loading') {
    return (
      <DashboardLayout pageTitle={t.devices.viewDetails}>
        <Card padding="none">
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </Card>
      </DashboardLayout>
    );
  }

  if (loadState !== 'ready' || !device) {
    const title =
      loadState === 'networkError'
        ? t.common.networkErrorTitle
        : loadState === 'unavailable'
        ? t.deviceDetails.notFoundTitle
        : t.common.loadErrorTitle;
    const description =
      loadState === 'networkError'
        ? t.common.networkErrorDesc
        : loadState === 'unavailable'
        ? t.devices.backendUnavailableDesc
        : t.common.loadErrorDesc;

    return (
      <DashboardLayout pageTitle={title}>
        <EmptyState
          icon={loadState === 'unavailable' ? ServerOff : Smartphone}
          title={title}
          description={description}
          action={
            <Link to="/devices">
              <Button>{t.deviceDetails.backToDevices}</Button>
            </Link>
          }
        />
      </DashboardLayout>
    );
  }

  const getCapNote = (noteKey: string) =>
    t.deviceDetails.capabilityNotes[noteKey as keyof typeof t.deviceDetails.capabilityNotes] || noteKey;

  const placeholderTextMap: Record<ModifiableCapability, string> = {
    screenMirroring: t.deviceDetails.placeholders.mirrorIdle,
    location: t.deviceDetails.placeholders.locationIdle,
    camera: t.deviceDetails.placeholders.cameraIdle,
    contacts: t.deviceDetails.placeholders.contactsEmpty,
    sms: t.deviceDetails.placeholders.smsEmpty,
    gallery: t.deviceDetails.placeholders.galleryEmpty,
    files: t.deviceDetails.placeholders.filesEmpty,
    appNotifications: t.deviceDetails.placeholders.notificationsEmpty,
  };

  const renderCapabilityPanel = (capKey: ModifiableCapability) => {
    const cap = device.capabilities[capKey];
    const TabMeta = TAB_ORDER.find((item) => item.key === capKey)!;
    const Icon = TabMeta.icon;

    return (
      <div className="space-y-6">
        <Card padding="lg" className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                  {t.deviceDetails.tabs[capKey]}
                </h2>
                <StateLabel state={cap.status} />
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {t.deviceDetails.sectionDescriptions[capKey]}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {cap.status === 'connected' ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleToggleConsent(capKey, false)}
                >
                  {t.deviceDetails.revokeConsentBtn}
                </Button>
              ) : (
                <Button
                  size="sm"
                  onClick={() => handleToggleConsent(capKey, true)}
                >
                  {t.deviceDetails.requestConsentBtn}
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-200 dark:border-slate-800 pt-4 text-sm">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.deviceDetails.permissionRequiredLabel}
              </p>
              <p className="mt-1 font-mono text-xs text-slate-800 dark:text-slate-200">
                {cap.permissionName}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.deviceDetails.consentStatusLabel}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                {cap.ownerConsentGranted
                  ? t.deviceDetails.consentGranted
                  : t.deviceDetails.consentMissing}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t.deviceDetails.meta.lastConnected}
              </p>
              <p className="mt-1 text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                {cap.lastCheckedAt ? formatDateTime(cap.lastCheckedAt, language) : t.common.unknown}
              </p>
            </div>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
            {getCapNote(cap.noteKey)}
          </p>
        </Card>

        {/* Honest non-faked viewport */}
        <Card padding="lg">
          <div className="flex flex-col items-center justify-center py-12 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 px-6">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
              <Icon className="h-6 w-6" aria-hidden="true" />
            </div>
            <h3 className="mt-4 text-base font-semibold text-slate-900 dark:text-white">
              {placeholderTextMap[capKey]}
            </h3>
            <p className="mt-1.5 text-xs font-medium text-blue-700 dark:text-blue-400">
              {t.deviceDetails.honestPreviewTitle}
            </p>
            <p className="mt-2 max-w-lg text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              {t.deviceDetails.honestPreviewDesc}
            </p>
          </div>
        </Card>

        {/* Explicit third-party boundaries for App Notifications */}
        {capKey === 'appNotifications' && (
          <Card padding="lg" className="space-y-4">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                {t.deviceDetails.thirdPartyTitle}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {t.deviceDetails.thirdPartyNote}
              </p>
            </div>
            <ul className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800 text-sm text-slate-700 dark:text-slate-300">
              <li className="py-3">{t.deviceDetails.apps.whatsapp}</li>
              <li className="py-3">{t.deviceDetails.apps.telegram}</li>
              <li className="py-3">{t.deviceDetails.apps.instagram}</li>
              <li className="py-3">{t.deviceDetails.apps.gmail}</li>
            </ul>
          </Card>
        )}
      </div>
    );
  };

  return (
    <DashboardLayout pageTitle={device.name}>
      <div className="space-y-6">
        <div className="flex flex-col gap-4">
          <Link
            to="/devices"
            className="inline-flex self-start items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors"
          >
            <BackArrow className="h-3.5 w-3.5" />
            <span>{t.deviceDetails.backToDevices}</span>
          </Link>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">
                  {device.name}
                </h1>
                <StateLabel state={device.status} />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {device.model} · {device.androidVersion} · {device.ownerLabel}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={handleToggleConnection}>
                {device.status === 'online' ? (
                  <>
                    <WifiOff className="h-4 w-4" />
                    <span>{t.deviceDetails.disconnectBtn}</span>
                  </>
                ) : (
                  <>
                    <Wifi className="h-4 w-4" />
                    <span>{t.deviceDetails.reconnectBtn}</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>

        {/* 10-section horizontal scrollable tab strip */}
        <div className="overflow-x-auto border-b border-slate-200 dark:border-slate-800">
          <nav className="flex items-center gap-1 min-w-max pb-px" aria-label="Device sections">
            {TAB_ORDER.map(({ key, icon: Icon }) => {
              const isActive = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                    isActive
                      ? 'border-blue-600 text-blue-700 dark:border-blue-400 dark:text-blue-300'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.deviceDetails.tabs[key]}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Active section content */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            <Card padding="lg" className="space-y-5">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {t.deviceDetails.tabs.overview}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {t.deviceDetails.sectionDescriptions.overview}
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-6 gap-y-5 border-t border-slate-200 dark:border-slate-800 pt-5 text-sm">
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.manufacturer}
                  </p>
                  <p className="mt-1 font-medium text-slate-900 dark:text-white">
                    {device.manufacturer}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.model}
                  </p>
                  <p className="mt-1 font-medium text-slate-900 dark:text-white">{device.model}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.androidVersion}
                  </p>
                  <p className="mt-1 font-medium text-slate-900 dark:text-white">
                    {device.androidVersion}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.battery}
                  </p>
                  <p className="mt-1 font-medium text-slate-900 dark:text-white tabular-nums">
                    {device.batteryLevel !== null
                      ? `${formatNumber(device.batteryLevel, language)}%`
                      : t.devices.batteryUnavailable}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.pairingCode}
                  </p>
                  <p className="mt-1 font-mono text-xs text-slate-900 dark:text-white">
                    {device.pairingCodeUsed}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.clientVersion}
                  </p>
                  <p className="mt-1 font-mono text-xs text-slate-700 dark:text-slate-300">
                    {device.appClientVersion}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.connectionType}
                  </p>
                  <p className="mt-1 font-medium text-slate-900 dark:text-white uppercase text-xs">
                    {device.connectionType}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.pairedAt}
                  </p>
                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                    {formatDateTime(device.pairedAt, language)}
                  </p>
                </div>
                <div className="col-span-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.meta.lastConnected}
                  </p>
                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-300 tabular-nums">
                    {formatDateTime(device.lastConnectedAt, language)}
                  </p>
                </div>
              </div>
            </Card>

            <Card padding="none">
              <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-4">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {t.deviceDetails.capabilityStateTitle}
                </h2>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {(Object.keys(device.capabilities) as ModifiableCapability[]).map((capKey) => {
                  const cap = device.capabilities[capKey];
                  return (
                    <div
                      key={capKey}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-6 py-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <div className="space-y-0.5">
                        <p className="text-sm font-medium text-slate-900 dark:text-white">
                          {t.deviceDetails.tabs[capKey]}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {cap.permissionName} · {getCapNote(cap.noteKey)}
                        </p>
                      </div>
                      <div className="flex items-center gap-4 shrink-0">
                        <StateLabel state={cap.status} />
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setActiveTab(capKey)}
                        >
                          {t.common.viewDetails}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          </div>
        )}

        {activeTab !== 'overview' &&
          activeTab !== 'connectionSettings' &&
          renderCapabilityPanel(activeTab)}

        {activeTab === 'connectionSettings' && (
          <div className="space-y-6">
            <Card padding="lg" className="space-y-6">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {t.deviceDetails.tabs.connectionSettings}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {t.deviceDetails.sectionDescriptions.connectionSettings}
                </p>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-b border-slate-200 dark:border-slate-800">
                <label className="flex items-start justify-between gap-4 py-4 cursor-pointer">
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-900 dark:text-white">
                      {t.deviceDetails.policies.requirePromptTitle}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t.deviceDetails.policies.requirePromptDesc}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={requirePrompt}
                    onChange={(e) => setRequirePrompt(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
                  />
                </label>

                <label className="flex items-start justify-between gap-4 py-4 cursor-pointer">
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-900 dark:text-white">
                      {t.deviceDetails.policies.persistentNotifTitle}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t.deviceDetails.policies.persistentNotifDesc}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={persistentNotif}
                    onChange={(e) => setPersistentNotif(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
                  />
                </label>

                <div className="flex items-start justify-between gap-4 py-4 opacity-80">
                  <div className="space-y-1">
                    <p className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white">
                      <Lock className="h-3.5 w-3.5 text-slate-500" />
                      <span>{t.deviceDetails.policies.unattendedTitle}</span>
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {t.deviceDetails.policies.unattendedDesc}
                    </p>
                  </div>
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                    {t.deviceDetails.policies.lockedPolicy}
                  </span>
                </div>
              </div>

              <div className="flex justify-end">
                <Button onClick={handleSavePolicy}>
                  {t.deviceDetails.policies.savePolicyBtn}
                </Button>
              </div>
            </Card>

            <Card padding="lg" className="border-rose-200 dark:border-rose-900/50 space-y-4">
              <div className="flex items-start gap-3">
                <ShieldAlert className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    {t.deviceDetails.policies.dangerZoneTitle}
                  </h3>
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {t.deviceDetails.policies.dangerZoneDesc}
                  </p>
                </div>
              </div>
              <div className="flex justify-end">
                <Button variant="danger" onClick={() => setRemoveOpen(true)}>
                  {t.devices.removeDevice}
                </Button>
              </div>
            </Card>
          </div>
        )}
      </div>

      <Modal
        open={removeOpen}
        onClose={() => setRemoveOpen(false)}
        title={t.devices.removeModalTitle}
        maxWidth="sm"
      >
        <div className="space-y-5">
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {t.devices.removeModalDesc}
          </p>
          <div className="flex justify-end gap-2.5">
            <Button variant="outline" onClick={() => setRemoveOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button variant="danger" onClick={handleRemoveDevice}>
              {t.common.remove}
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardLayout>
  );
}
