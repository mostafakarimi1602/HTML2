import { APP_CONFIG } from '../config/app';
import type { ActivityEvent, ApiResult, DeviceCapabilityKey, ManagedDevice } from '../types';
import { apiRequest, shouldUseMockAdapter } from './apiClient';
import {
  createSeedActivities,
  createSeedDevices,
  readStorage,
  writeStorage,
} from './mockAdapters';

type ModifiableCapability = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;

function appendActivity(event: Omit<ActivityEvent, 'id' | 'timestamp' | 'isDemo'>): ActivityEvent {
  const list = readStorage<ActivityEvent[]>(APP_CONFIG.storageKeys.activities, createSeedActivities);
  const entry: ActivityEvent = {
    ...event,
    id: `act_${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    isDemo: true,
  };
  writeStorage(APP_CONFIG.storageKeys.activities, [entry, ...list].slice(0, 100));
  return entry;
}

export const deviceService = {
  async listDevices(): Promise<ApiResult<ManagedDevice[]>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice[]>('/api/devices');
    }
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    return { ok: true, source: 'mock', data: devices };
  },

  async getDevice(id: string): Promise<ApiResult<ManagedDevice>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice>(`/api/devices/${id}`);
    }
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    const found = devices.find((d) => d.id === id);
    if (!found) {
      return {
        ok: false,
        source: 'mock',
        error: { code: 'NOT_FOUND', message: 'Device not found' },
      };
    }
    return { ok: true, source: 'mock', data: found };
  },

  async registerSampleDevice(input: {
    name: string;
    ownerLabel: string;
    model: string;
    androidVersion: string;
    pairingCode: string;
    actor: string;
  }): Promise<ApiResult<ManagedDevice>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice>('/api/devices/pair', {
        method: 'POST',
        body: input,
      });
    }
    await new Promise((r) => setTimeout(r, 240));
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    const now = new Date().toISOString();
    const newDevice: ManagedDevice = {
      id: `dev_${crypto.randomUUID().slice(0, 8)}`,
      name: input.name.trim(),
      model: input.model.trim() || 'Android Handset',
      manufacturer: 'Android',
      androidVersion: input.androidVersion.trim() || 'Android 14',
      appClientVersion: '1.2.0-preview',
      status: 'offline',
      lastConnectedAt: now,
      pairedAt: now,
      batteryLevel: null,
      isCharging: null,
      connectionType: 'unknown',
      ownerLabel: input.ownerLabel.trim() || input.actor,
      pairingCodeUsed: input.pairingCode,
      isDemo: true,
      consentPolicy: {
        requirePromptPerSession: true,
        showPersistentNotification: true,
        allowUnattendedAccess: false,
      },
      capabilities: {
        screenMirroring: {
          status: 'awaiting_permission',
          permissionName: 'MediaProjection',
          lastCheckedAt: null,
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'screen_awaiting',
        },
        location: {
          status: 'awaiting_permission',
          permissionName: 'ACCESS_FINE_LOCATION',
          lastCheckedAt: null,
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'location_awaiting',
        },
        camera: {
          status: 'awaiting_permission',
          permissionName: 'CAMERA',
          lastCheckedAt: null,
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'camera_awaiting',
        },
        contacts: {
          status: 'awaiting_permission',
          permissionName: 'READ_CONTACTS',
          lastCheckedAt: null,
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'contacts_awaiting',
        },
        sms: {
          status: 'unavailable',
          permissionName: 'READ_SMS',
          lastCheckedAt: null,
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'sms_unavailable',
        },
        gallery: {
          status: 'awaiting_permission',
          permissionName: 'Photo Picker (Scoped)',
          lastCheckedAt: null,
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'gallery_awaiting',
        },
        files: {
          status: 'awaiting_permission',
          permissionName: 'Storage Access Framework (SAF)',
          lastCheckedAt: null,
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'files_awaiting',
        },
        appNotifications: {
          status: 'awaiting_permission',
          permissionName: 'NotificationListenerService',
          lastCheckedAt: null,
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'notif_awaiting',
        },
      },
    };

    writeStorage(APP_CONFIG.storageKeys.devices, [newDevice, ...devices]);
    appendActivity({
      deviceId: newDevice.id,
      deviceName: newDevice.name,
      category: 'pairing',
      severity: 'info',
      titleKey: 'devicePaired',
      detailText: `Sample pairing code ${input.pairingCode} registered (awaiting consent)`,
      actor: input.actor,
    });
    return { ok: true, source: 'mock', data: newDevice };
  },

  async removeDevice(id: string, actor: string): Promise<ApiResult<ManagedDevice[]>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice[]>(`/api/devices/${id}`, { method: 'DELETE' });
    }
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    const target = devices.find((d) => d.id === id);
    const next = devices.filter((d) => d.id !== id);
    writeStorage(APP_CONFIG.storageKeys.devices, next);
    if (target) {
      appendActivity({
        deviceId: target.id,
        deviceName: target.name,
        category: 'pairing',
        severity: 'warning',
        titleKey: 'deviceRemoved',
        detailText: `Tokens revoked and device unpaired from workspace`,
        actor,
      });
    }
    return { ok: true, source: 'mock', data: next };
  },

  async setConnectionStatus(
    id: string,
    status: 'online' | 'offline',
    actor: string
  ): Promise<ApiResult<ManagedDevice>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice>(`/api/devices/${id}/connection`, {
        method: 'POST',
        body: { status },
      });
    }
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    const index = devices.findIndex((d) => d.id === id);
    if (index === -1) {
      return { ok: false, source: 'mock', error: { code: 'NOT_FOUND', message: 'Device not found' } };
    }
    const updated: ManagedDevice = {
      ...devices[index],
      status,
      lastConnectedAt: new Date().toISOString(),
    };
    devices[index] = updated;
    writeStorage(APP_CONFIG.storageKeys.devices, devices);
    appendActivity({
      deviceId: updated.id,
      deviceName: updated.name,
      category: 'connection',
      severity: status === 'offline' ? 'warning' : 'info',
      titleKey: status === 'offline' ? 'sessionDisconnected' : 'sessionConnected',
      detailText: status === 'offline' ? 'Session disconnected from web console' : 'Preview connection re-established',
      actor,
    });
    return { ok: true, source: 'mock', data: updated };
  },

  async toggleCapabilityConsent(
    id: string,
    capability: ModifiableCapability,
    grant: boolean,
    actor: string
  ): Promise<ApiResult<ManagedDevice>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice>(`/api/devices/${id}/capabilities/${capability}`, {
        method: 'PATCH',
        body: { grant },
      });
    }
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    const index = devices.findIndex((d) => d.id === id);
    if (index === -1) {
      return { ok: false, source: 'mock', error: { code: 'NOT_FOUND', message: 'Device not found' } };
    }
    const current = devices[index];
    const readyNoteMap: Record<ModifiableCapability, string> = {
      screenMirroring: 'screen_ready',
      location: 'location_ready',
      camera: 'camera_awaiting',
      contacts: 'contacts_ready',
      sms: 'sms_awaiting',
      gallery: 'gallery_ready',
      files: 'files_ready',
      appNotifications: 'notif_ready',
    };
    const awaitNoteMap: Record<ModifiableCapability, string> = {
      screenMirroring: 'screen_awaiting',
      location: 'location_awaiting',
      camera: 'camera_awaiting',
      contacts: 'contacts_awaiting',
      sms: 'sms_awaiting',
      gallery: 'gallery_awaiting',
      files: 'files_awaiting',
      appNotifications: 'notif_awaiting',
    };

    const updated: ManagedDevice = {
      ...current,
      capabilities: {
        ...current.capabilities,
        [capability]: {
          ...current.capabilities[capability],
          status: grant ? 'connected' : 'awaiting_permission',
          ownerConsentGranted: grant,
          lastCheckedAt: new Date().toISOString(),
          noteKey: grant ? readyNoteMap[capability] : awaitNoteMap[capability],
        },
      },
    };
    devices[index] = updated;
    writeStorage(APP_CONFIG.storageKeys.devices, devices);
    appendActivity({
      deviceId: updated.id,
      deviceName: updated.name,
      category: 'permission',
      severity: grant ? 'info' : 'warning',
      titleKey: grant ? 'permissionRequested' : 'permissionRevoked',
      detailText: `${capability} → ${grant ? 'connected (demo consent)' : 'awaiting_permission'}`,
      actor,
    });
    return { ok: true, source: 'mock', data: updated };
  },

  async updateConsentPolicy(
    id: string,
    patch: { requirePromptPerSession: boolean; showPersistentNotification: boolean },
    actor: string
  ): Promise<ApiResult<ManagedDevice>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ManagedDevice>(`/api/devices/${id}/policy`, {
        method: 'PATCH',
        body: patch,
      });
    }
    const devices = readStorage<ManagedDevice[]>(APP_CONFIG.storageKeys.devices, createSeedDevices);
    const index = devices.findIndex((d) => d.id === id);
    if (index === -1) {
      return { ok: false, source: 'mock', error: { code: 'NOT_FOUND', message: 'Device not found' } };
    }
    const updated: ManagedDevice = {
      ...devices[index],
      consentPolicy: {
        requirePromptPerSession: patch.requirePromptPerSession,
        showPersistentNotification: patch.showPersistentNotification,
        allowUnattendedAccess: false,
      },
    };
    devices[index] = updated;
    writeStorage(APP_CONFIG.storageKeys.devices, devices);
    appendActivity({
      deviceId: updated.id,
      deviceName: updated.name,
      category: 'security',
      severity: 'info',
      titleKey: 'policyUpdated',
      detailText: 'Session consent and notification policy saved',
      actor,
    });
    return { ok: true, source: 'mock', data: updated };
  },

  async listActivities(): Promise<ApiResult<ActivityEvent[]>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ActivityEvent[]>('/api/activity');
    }
    const list = readStorage<ActivityEvent[]>(APP_CONFIG.storageKeys.activities, createSeedActivities);
    return { ok: true, source: 'mock', data: list };
  },

  logAccountEvent(titleKey: string, detailText: string, category: ActivityEvent['category'], actor: string): void {
    appendActivity({
      deviceId: null,
      deviceName: null,
      category,
      severity: 'info',
      titleKey,
      detailText,
      actor,
    });
  },
};
