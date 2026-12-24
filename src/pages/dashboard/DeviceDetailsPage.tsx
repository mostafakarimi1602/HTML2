import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Camera,
  CheckCircle2,
  Clock,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  MapPin,
  MessageSquare,
  MonitorSmartphone,
  Send,
  ServerOff,
  ShieldAlert,
  SlidersHorizontal,
  Smartphone,
  Users,
  WifiOff,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout';
import { useLanguage } from '../../hooks/useLanguage';
import { useToast } from '../../hooks/useToast';
import { useVisibilityPolling } from '../../hooks/useVisibilityPolling';
import { isNotFoundApiError, isUnavailableApiError } from '../../services/apiClient';
import { deviceService } from '../../services/deviceService';
import { formatDateTime, formatNumber } from '../../translations';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { StateLabel } from '../../components/ui/StateLabel';
import { EmptyState, SkeletonRow } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import type { DeviceCapabilityKey, DeviceCommand, ManagedDevice } from '../../types';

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
type LoadState = 'loading' | 'ready' | 'notFound' | 'unavailable' | 'networkError' | 'error';
const COMMAND_PAGE_SIZE = 30;

export function DeviceDetailsPage() {
  const { deviceId } = useParams<{ deviceId: string }>();
  const navigate = useNavigate();
  const { t, language, isRtl } = useLanguage();
  const { showToast } = useToast();

  const [device, setDevice] = useState<ManagedDevice | null>(null);
  const [commands, setCommands] = useState<DeviceCommand[]>([]);
  const [commandsHasMore, setCommandsHasMore] = useState(false);
  const [loadingMoreCommands, setLoadingMoreCommands] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState(false);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [activeTab, setActiveTab] = useState<DeviceCapabilityKey>('overview');
  const [removeOpen, setRemoveOpen] = useState(false);

  const [disconnecting, setDisconnecting] = useState(false);
  const [togglingCap, setTogglingCap] = useState<ModifiableCapability | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [removingDevice, setRemovingDevice] = useState(false);

  const [requirePrompt, setRequirePrompt] = useState(true);
  const [persistentNotif, setPersistentNotif] = useState(true);

  const mountedRef = useRef(true);
  const actionInFlightRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const loadedMoreRef = useRef(false);
  const refreshInFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const BackArrow = isRtl ? ArrowRight : ArrowLeft;

  const upsertCommand = useCallback((cmd?: DeviceCommand) => {
    if (!cmd) return;
    setCommands((prev) => {
      const without = prev.filter((item) => item.id !== cmd.id);
      return [cmd, ...without];
    });
  }, []);

  useEffect(() => {
    if (!deviceId) {
      setLoadState('notFound');
      return;
    }
    let active = true;
    setLoadState('loading');
    setRefreshError(false);
    setCommandsHasMore(false);
    loadedMoreRef.current = false;

    Promise.allSettled([
      deviceService.getDevice(deviceId),
      deviceService.listDeviceCommands(deviceId, { limit: COMMAND_PAGE_SIZE, offset: 0 }),
    ]).then(([devSettled, cmdSettled]) => {
      if (!active) return;
      if (devSettled.status === 'fulfilled' && devSettled.value.ok && devSettled.value.data) {
        setDevice(devSettled.value.data);
        setRequirePrompt(devSettled.value.data.consentPolicy.requirePromptPerSession);
        setPersistentNotif(devSettled.value.data.consentPolicy.showPersistentNotification);
        if (cmdSettled.status === 'fulfilled' && cmdSettled.value.ok && cmdSettled.value.data) {
          setCommands(cmdSettled.value.data.commands);
          setCommandsHasMore(cmdSettled.value.data.hasMore);
        } else {
          setCommands([]);
          setCommandsHasMore(false);
          setRefreshError(true);
        }
        setLastRefreshedAt(new Date().toISOString());
        setLoadState('ready');
      } else {
        setDevice(null);
        setCommands([]);
        setCommandsHasMore(false);
        const code = devSettled.status === 'fulfilled' ? devSettled.value.error?.code : 'NETWORK_ERROR';
        if (code === 'NETWORK_ERROR') {
          setLoadState('networkError');
        } else if (isNotFoundApiError(code)) {
          setLoadState('notFound');
        } else if (isUnavailableApiError(code)) {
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

  const refreshDetailsSilently = useCallback(async () => {
    if (!deviceId || refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    try {
      const [devSettled, cmdSettled] = await Promise.allSettled([
        deviceService.getDevice(deviceId),
        deviceService.listDeviceCommands(deviceId, { limit: COMMAND_PAGE_SIZE, offset: 0 }),
      ]);
      if (!mountedRef.current) return;

      if (devSettled.status === 'fulfilled' && devSettled.value.ok && devSettled.value.data) {
        setDevice(devSettled.value.data);
        if (cmdSettled.status === 'fulfilled' && cmdSettled.value.ok && cmdSettled.value.data) {
          const fresh = cmdSettled.value.data.commands;
          const serverHasMore = cmdSettled.value.data.hasMore;
          const freshIds = new Set(fresh.map((c) => c.id));
          setCommands((prev) => {
            if (!loadedMoreRef.current) return fresh;
            const older = prev.filter((c) => !freshIds.has(c.id));
            return [...fresh, ...older];
          });
          setCommandsHasMore((prevMore) => (loadedMoreRef.current ? prevMore : serverHasMore));
          setRefreshError(false);
        } else {
          setRefreshError(true);
        }
        setLastRefreshedAt(new Date().toISOString());
      } else {
        setRefreshError(true);
      }
    } catch {
      if (!mountedRef.current) return;
      setRefreshError(true);
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [deviceId]);

  useVisibilityPolling({
    intervalMs: 4000,
    enabled: loadState === 'ready' && Boolean(deviceId),
    onPoll: refreshDetailsSilently,
  });

  const handleLoadMoreCommands = async () => {
    if (!deviceId || loadingMoreRef.current || !commandsHasMore) return;
    loadingMoreRef.current = true;
    setLoadingMoreCommands(true);
    try {
      const res = await deviceService.listDeviceCommands(deviceId, {
        limit: COMMAND_PAGE_SIZE,
        offset: commands.length,
      });
      if (!mountedRef.current) return;
      if (res.ok && res.data) {
        loadedMoreRef.current = true;
        setCommands((prev) => {
          const existingIds = new Set(prev.map((c) => c.id));
          const uniqueNext = res.data!.commands.filter((c) => !existingIds.has(c.id));
          return [...prev, ...uniqueNext];
        });
        setCommandsHasMore(res.data.hasMore);
      } else {
        showToast(t.common.actionFailed, 'error');
      }
    } catch {
      if (!mountedRef.current) return;
      showToast(t.common.actionFailed, 'error');
    } finally {
      loadingMoreRef.current = false;
      if (mountedRef.current) {
        setLoadingMoreCommands(false);
      }
    }
  };

  const handleDisconnect = async () => {
    if (!device || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setDisconnecting(true);
    try {
      const res = await deviceService.disconnectDevice(device.id);
      if (!mountedRef.current) return;
      if (res.ok && res.data) {
        setDevice(res.data);
        upsertCommand(res.data.command);
        showToast(t.deviceDetails.disconnectSuccess, 'info');
      } else {
        showToast(t.common.actionFailed, 'error');
      }
    } catch {
      if (!mountedRef.current) return;
      showToast(t.common.actionFailed, 'error');
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setDisconnecting(false);
      }
    }
  };

  const handleToggleConsent = async (cap: ModifiableCapability, grant: boolean) => {
    if (!device || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setTogglingCap(cap);
    try {
      const res = await deviceService.toggleCapabilityConsent(device.id, cap, grant);
      if (!mountedRef.current) return;
      if (res.ok && res.data) {
        setDevice(res.data);
        upsertCommand(res.data.command);
        showToast(
          grant ? t.deviceDetails.consentRequestedToast : t.deviceDetails.consentRevokedToast,
          'info'
        );
      } else {
        showToast(t.common.actionFailed, 'error');
      }
    } catch {
      if (!mountedRef.current) return;
      showToast(t.common.actionFailed, 'error');
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setTogglingCap(null);
      }
    }
  };

  const handleSavePolicy = async () => {
    if (!device || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setSavingPolicy(true);
    try {
      const res = await deviceService.updateConsentPolicy(device.id, {
        requirePromptPerSession: requirePrompt,
        showPersistentNotification: persistentNotif,
      });
      if (!mountedRef.current) return;
      if (res.ok && res.data) {
        setDevice(res.data);
        showToast(t.deviceDetails.policies.policySaved, 'success');
      } else {
        showToast(t.common.actionFailed, 'error');
      }
    } catch {
      if (!mountedRef.current) return;
      showToast(t.common.actionFailed, 'error');
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setSavingPolicy(false);
      }
    }
  };

  const handleRemoveDevice = async () => {
    if (!device || actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setRemovingDevice(true);
    try {
      const res = await deviceService.removeDevice(device.id);
      if (!mountedRef.current) return;
      if (res.ok) {
        showToast(t.devices.removeSuccess, 'info');
        navigate('/devices');
      } else {
        showToast(t.devices.removeFailed, 'error');
        setRemoveOpen(false);
      }
    } catch {
      if (!mountedRef.current) return;
      showToast(t.devices.removeFailed, 'error');
      setRemoveOpen(false);
    } finally {
      actionInFlightRef.current = false;
      if (mountedRef.current) {
        setRemovingDevice(false);
      }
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
        : loadState === 'notFound'
        ? t.deviceDetails.notFoundTitle
        : loadState === 'unavailable'
        ? t.devices.backendUnavailableTitle
        : t.common.loadErrorTitle;
    const description =
      loadState === 'networkError'
        ? t.common.networkErrorDesc
        : loadState === 'notFound'
        ? t.deviceDetails.notFoundDesc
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

  const renderCommandStatus = (cmd: DeviceCommand) => {
    const isOfflinePending = cmd.status === 'pending' && device.status === 'offline';
    const label = isOfflinePending
      ? t.deviceDetails.commands.statuses.pendingOffline
      : t.deviceDetails.commands.statuses[cmd.status];

    if (cmd.status === 'succeeded') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    }
    if (cmd.status === 'failed' || cmd.status === 'expired') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 whitespace-nowrap">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    }
    if (cmd.status === 'delivered') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400 whitespace-nowrap">
          <Send className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  };

  const renderCommandDetails = (cmd: DeviceCommand): string => {
    if (cmd.payloadInvalid || cmd.payload === null) {
      return t.deviceDetails.commands.invalidPayload;
    }
    if (cmd.status === 'failed' && cmd.errorCode) {
      return cmd.errorCode;
    }
    if (cmd.status === 'pending' && device.status === 'offline') {
      return t.deviceDetails.commands.offlinePendingNote;
    }
    if (cmd.status === 'delivered') {
      return t.deviceDetails.commands.deliveredNote;
    }
    if (cmd.status === 'succeeded' && cmd.result) {
      const parts: string[] = [];
      if (cmd.commandType === 'REQUEST_CAPABILITY' && 'osPermissionGranted' in cmd.result) {
        parts.push(
          cmd.result.osPermissionGranted
            ? t.deviceDetails.commands.resultLabels.osPermissionGranted
            : t.deviceDetails.commands.resultLabels.osPermissionMissing
        );
        if (cmd.result.appConsentGranted) {
          parts.push(t.deviceDetails.commands.resultLabels.appConsentGranted);
        }
        if (cmd.result.sessionReady === true) {
          parts.push(t.deviceDetails.commands.resultLabels.sessionReady);
        } else if (cmd.result.sessionReady === false) {
          parts.push(t.deviceDetails.commands.resultLabels.sessionNotReady);
        } else {
          parts.push(t.deviceDetails.commands.resultLabels.sessionReadyNotReported);
        }
      } else if (cmd.commandType === 'REVOKE_CAPABILITY' && 'operationStopped' in cmd.result) {
        if (cmd.result.operationStopped) {
          parts.push(t.deviceDetails.commands.resultLabels.operationStopped);
        }
        if (cmd.result.osPermissionRevoked === true) {
          parts.push(t.deviceDetails.commands.resultLabels.osPermissionRevoked);
        } else if (cmd.result.osPermissionRevoked === false) {
          parts.push(t.deviceDetails.commands.resultLabels.osPermissionNotRevoked);
        } else {
          parts.push(t.deviceDetails.commands.resultLabels.osPermissionNotReported);
        }
      } else if (cmd.commandType === 'DISCONNECT' && 'sessionStopped' in cmd.result) {
        if (cmd.result.sessionStopped) {
          parts.push(t.deviceDetails.commands.resultLabels.sessionStopped);
        }
        if (cmd.result.resourcesReleased === true) {
          parts.push(t.deviceDetails.commands.resultLabels.resourcesReleased);
        } else if (cmd.result.resourcesReleased === false) {
          parts.push(t.deviceDetails.commands.resultLabels.resourcesReleasedFalse);
        } else {
          parts.push(t.deviceDetails.commands.resultLabels.resourcesReleasedNotReported);
        }
      }
      return parts.join(' · ') || '—';
    }
    return '—';
  };

  const formatCommandTarget = (cmd: DeviceCommand): string => {
    const typeLabel = t.deviceDetails.commands.types[cmd.commandType];
    if (cmd.payload && 'capability' in cmd.payload) {
      return `${typeLabel} · ${t.deviceDetails.tabs[cmd.payload.capability]}`;
    }
    if (cmd.payloadInvalid || cmd.payload === null) {
      return `${typeLabel} · ${t.deviceDetails.commands.invalidPayload}`;
    }
    return typeLabel;
  };

  const renderCapabilityPanel = (capKey: ModifiableCapability) => {
    const cap = device.capabilities[capKey];
    const TabMeta = TAB_ORDER.find((item) => item.key === capKey)!;
    const Icon = TabMeta.icon;
    const latestCmd = commands.find(
      (cmd) => cmd.payload !== null && 'capability' in cmd.payload && cmd.payload.capability === capKey
    );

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
                  loading={togglingCap === capKey}
                  disabled={togglingCap !== null}
                  onClick={() => void handleToggleConsent(capKey, false)}
                >
                  {t.deviceDetails.revokeConsentBtn}
                </Button>
              ) : (
                <Button
                  size="sm"
                  loading={togglingCap === capKey}
                  disabled={togglingCap !== null}
                  onClick={() => void handleToggleConsent(capKey, true)}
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

          {latestCmd && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  {formatCommandTarget(latestCmd)}
                </span>
                {renderCommandStatus(latestCmd)}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {renderCommandDetails(latestCmd)}
              </p>
              {latestCmd.commandType === 'REVOKE_CAPABILITY' && (
                <p className="text-xs text-slate-500 dark:text-slate-400 pt-0.5">
                  {t.deviceDetails.commands.revokeBoundaryNote}
                </p>
              )}
            </div>
          )}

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
              {lastRefreshedAt && (
                <p className="text-xs text-slate-400 dark:text-slate-500 tabular-nums">
                  {t.devices.lastRefreshedLabel} {formatDateTime(lastRefreshedAt, language)}
                </p>
              )}
              {refreshError && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {t.devices.refreshErrorKeepingData}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {device.status === 'online' ? (
                <Button
                  variant="outline"
                  size="sm"
                  loading={disconnecting}
                  disabled={disconnecting}
                  onClick={() => void handleDisconnect()}
                >
                  <WifiOff className="h-4 w-4" />
                  <span>{t.deviceDetails.disconnectBtn}</span>
                </Button>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t.deviceDetails.offlineHeartbeatNote}
                </p>
              )}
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

            <Card padding="none">
              <div className="border-b border-slate-200 dark:border-slate-800 px-6 py-4 space-y-0.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {t.deviceDetails.commands.title}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {t.deviceDetails.commands.subtitle}
                </p>
              </div>
              {commands.length === 0 ? (
                <div className="px-6 py-8 text-center space-y-1">
                  <p className="text-sm font-medium text-slate-900 dark:text-white">
                    {t.deviceDetails.commands.emptyTitle}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {t.deviceDetails.commands.emptyDesc}
                  </p>
                </div>
              ) : (
                <div className="space-y-0">
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                          <th className="py-3 px-6 text-start font-medium">
                            {t.deviceDetails.commands.columns.command}
                          </th>
                          <th className="py-3 px-4 text-start font-medium">
                            {t.deviceDetails.commands.columns.status}
                          </th>
                          <th className="py-3 px-4 text-start font-medium hidden sm:table-cell">
                            {t.deviceDetails.commands.columns.attempts}
                          </th>
                          <th className="py-3 px-4 text-start font-medium hidden md:table-cell">
                            {t.deviceDetails.commands.columns.created}
                          </th>
                          <th className="py-3 px-6 text-start font-medium hidden lg:table-cell">
                            {t.deviceDetails.commands.columns.details}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {commands.map((cmd) => (
                          <tr key={cmd.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                            <td className="py-3.5 px-6">
                              <p className="text-xs sm:text-sm font-medium text-slate-900 dark:text-white">
                                {formatCommandTarget(cmd)}
                              </p>
                              <p className="font-mono text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                                {cmd.id}
                              </p>
                            </td>
                            <td className="py-3.5 px-4">{renderCommandStatus(cmd)}</td>
                            <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300 tabular-nums hidden sm:table-cell">
                              {formatNumber(cmd.attemptCount, language)}
                            </td>
                            <td className="py-3.5 px-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap hidden md:table-cell">
                              {formatDateTime(cmd.createdAt, language)}
                            </td>
                            <td className="py-3.5 px-6 text-xs text-slate-600 dark:text-slate-400 max-w-xs hidden lg:table-cell">
                              {renderCommandDetails(cmd)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {commandsHasMore && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-200 dark:border-slate-800 px-6 py-3">
                      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {t.deviceDetails.commands.showingCount.replace(
                          '{count}',
                          formatNumber(commands.length, language)
                        )}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        loading={loadingMoreCommands}
                        disabled={loadingMoreCommands}
                        onClick={() => void handleLoadMoreCommands()}
                      >
                        {t.deviceDetails.commands.loadMore}
                      </Button>
                    </div>
                  )}
                </div>
              )}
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
                <Button
                  loading={savingPolicy}
                  disabled={savingPolicy}
                  onClick={() => void handleSavePolicy()}
                >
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
            <Button variant="outline" disabled={removingDevice} onClick={() => setRemoveOpen(false)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="danger"
              loading={removingDevice}
              disabled={removingDevice}
              onClick={() => void handleRemoveDevice()}
            >
              {t.common.remove}
            </Button>
          </div>
        </div>
      </Modal>
    </DashboardLayout>
  );
}
