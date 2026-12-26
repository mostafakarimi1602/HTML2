import type {
  ActivityEvent,
  ApiResult,
  DeviceActionResponse,
  DeviceCapabilityKey,
  DeviceCommand,
  DeviceCommandListResponse,
  DeviceCommandStatus,
  ManagedDevice,
} from '../types';
import { apiRequest } from './apiClient';
import { authService } from './authService';
import { normalizePairingHints, validatePairingCodeResponse } from '../utils/pairingCode';

type ModifiableCapability = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;

export interface PairingCodeResponse {
  pairingId: string;
  pairingCode: string;
  expiresAt: string;
  ttlSeconds: number;
}

export const deviceService = {
  async listDevices(): Promise<ApiResult<ManagedDevice[]>> {
    return apiRequest<ManagedDevice[]>('/api/devices', {
      method: 'GET',
      credentials: 'include',
    });
  },

  async getDevice(id: string): Promise<ApiResult<ManagedDevice>> {
    return apiRequest<ManagedDevice>(`/api/devices/${encodeURIComponent(id)}`, {
      method: 'GET',
      credentials: 'include',
    });
  },

  async listDeviceCommands(
    id: string,
    options: { limit?: number; offset?: number; status?: DeviceCommandStatus | 'all' } = {}
  ): Promise<ApiResult<DeviceCommandListResponse>> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.offset !== undefined) params.set('offset', String(options.offset));
    if (options.status && options.status !== 'all') params.set('status', options.status);
    const qs = params.toString();
    return apiRequest<DeviceCommandListResponse>(
      `/api/devices/${encodeURIComponent(id)}/commands${qs ? `?${qs}` : ''}`,
      {
        method: 'GET',
        credentials: 'include',
      }
    );
  },

  async getDeviceCommand(id: string, commandId: string): Promise<ApiResult<DeviceCommand>> {
    return apiRequest<DeviceCommand>(
      `/api/devices/${encodeURIComponent(id)}/commands/${encodeURIComponent(commandId)}`,
      {
        method: 'GET',
        credentials: 'include',
      }
    );
  },

  async createPairingCode(input?: {
    deviceNameHint?: string;
    ownerLabelHint?: string;
  }): Promise<ApiResult<PairingCodeResponse>> {
    const normalized = normalizePairingHints(input);
    if (!normalized.ok) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: normalized.code,
          message: normalized.message,
        },
      };
    }

    const result = await apiRequest<PairingCodeResponse>('/api/devices/pairing-codes', {
      method: 'POST',
      body: normalized.body,
      credentials: 'include',
      csrfToken: authService.getCsrfToken() ?? undefined,
    });

    if (!result.ok) {
      return result;
    }

    const validated = validatePairingCodeResponse(result.data);
    if (!validated) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: 'INVALID_PAIRING_RESPONSE',
          message: 'Pairing service returned an unexpected response.',
        },
      };
    }

    return {
      ok: true,
      source: 'api',
      data: validated,
    };
  },

  async removeDevice(id: string): Promise<ApiResult<ManagedDevice[]>> {
    return apiRequest<ManagedDevice[]>(`/api/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
      csrfToken: authService.getCsrfToken() ?? undefined,
    });
  },

  async disconnectDevice(id: string): Promise<ApiResult<DeviceActionResponse>> {
    return apiRequest<DeviceActionResponse>(`/api/devices/${encodeURIComponent(id)}/connection`, {
      method: 'POST',
      body: { status: 'offline' },
      credentials: 'include',
      csrfToken: authService.getCsrfToken() ?? undefined,
    });
  },

  async toggleCapabilityConsent(
    id: string,
    capability: ModifiableCapability,
    grant: boolean
  ): Promise<ApiResult<DeviceActionResponse>> {
    return apiRequest<DeviceActionResponse>(
      `/api/devices/${encodeURIComponent(id)}/capabilities/${encodeURIComponent(capability)}`,
      {
        method: 'PATCH',
        body: { grant },
        credentials: 'include',
        csrfToken: authService.getCsrfToken() ?? undefined,
      }
    );
  },

  async updateConsentPolicy(
    id: string,
    patch: { requirePromptPerSession: boolean; showPersistentNotification: boolean }
  ): Promise<ApiResult<ManagedDevice>> {
    return apiRequest<ManagedDevice>(`/api/devices/${encodeURIComponent(id)}/policy`, {
      method: 'PATCH',
      body: patch,
      credentials: 'include',
      csrfToken: authService.getCsrfToken() ?? undefined,
    });
  },

  async listActivities(): Promise<ApiResult<ActivityEvent[]>> {
    return apiRequest<ActivityEvent[]>('/api/activity', {
      method: 'GET',
      credentials: 'include',
    });
  },
};
