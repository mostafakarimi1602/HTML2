import type { ActivityEvent, ApiResult, DeviceCapabilityKey, ManagedDevice } from '../types';
import { apiRequest } from './apiClient';
import { authService } from './authService';

type ModifiableCapability = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;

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

  async removeDevice(id: string): Promise<ApiResult<ManagedDevice[]>> {
    return apiRequest<ManagedDevice[]>(`/api/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      credentials: 'include',
      csrfToken: authService.getCsrfToken() ?? undefined,
    });
  },

  async setConnectionStatus(
    id: string,
    status: 'online' | 'offline'
  ): Promise<ApiResult<ManagedDevice>> {
    return apiRequest<ManagedDevice>(`/api/devices/${encodeURIComponent(id)}/connection`, {
      method: 'POST',
      body: { status },
      credentials: 'include',
      csrfToken: authService.getCsrfToken() ?? undefined,
    });
  },

  async toggleCapabilityConsent(
    id: string,
    capability: ModifiableCapability,
    grant: boolean
  ): Promise<ApiResult<ManagedDevice>> {
    return apiRequest<ManagedDevice>(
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
