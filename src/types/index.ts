export type Language = 'en' | 'fa';
export type Theme = 'light' | 'dark';

export type DeviceOnlineStatus = 'online' | 'offline';
export type CapabilityStatus = 'connected' | 'awaiting_permission' | 'unavailable';

export type DeviceCapabilityKey =
  | 'overview'
  | 'screenMirroring'
  | 'location'
  | 'camera'
  | 'contacts'
  | 'sms'
  | 'gallery'
  | 'files'
  | 'appNotifications'
  | 'connectionSettings';

export interface CapabilityState {
  status: CapabilityStatus;
  permissionName: string;
  lastCheckedAt: string | null;
  requiresLiveSession: boolean;
  ownerConsentGranted: boolean;
  noteKey: string;
}

export interface ManagedDevice {
  id: string;
  name: string;
  model: string;
  manufacturer: string;
  androidVersion: string;
  appClientVersion: string;
  status: DeviceOnlineStatus;
  lastConnectedAt: string;
  pairedAt: string;
  batteryLevel: number | null;
  isCharging: boolean | null;
  connectionType: 'wifi' | 'cellular' | 'unknown';
  ownerLabel: string;
  pairingCodeUsed: string;
  isDemo: boolean;
  consentPolicy: {
    requirePromptPerSession: boolean;
    showPersistentNotification: boolean;
    allowUnattendedAccess: false;
  };
  capabilities: Record<Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>, CapabilityState>;
}

export interface ActivityEvent {
  id: string;
  deviceId: string | null;
  deviceName: string | null;
  category: 'pairing' | 'connection' | 'permission' | 'security' | 'account' | 'billing';
  severity: 'info' | 'warning' | 'critical';
  titleKey: string;
  detailText: string;
  actor: string;
  timestamp: string;
  isDemo: boolean;
}

export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  registeredVia: 'android' | 'demo';
  role: 'owner' | 'admin';
  organizationName: string;
  createdAt: string;
  twoFactorEnabled: boolean;
  isDemo: boolean;
}

export interface AuthSession {
  user: AuthUser;
  /** Returned only to Android Bearer clients; web sessions use HttpOnly cookies. */
  token?: string;
  tokenType: 'Bearer' | 'Cookie';
  /** Session-bound CSRF token returned to web clients and held strictly in memory. */
  csrfToken?: string;
  sessionId: string;
  issuedAt: string;
  expiresAt: string;
}

export interface ActiveSessionItem {
  id: string;
  deviceLabel: string;
  browser: string;
  locationLabel: string;
  ipMasked: string;
  lastActiveAt: string;
  isCurrent: boolean;
}

export type PlanId = 'free' | 'pro' | 'business';
export type BillingCycle = 'monthly' | 'annual';

export interface SubscriptionPlan {
  id: PlanId;
  monthlyPriceUsd: number;
  annualPriceUsd: number;
  maxDevices: string;
  retentionDays: number;
  teamSeats: string;
  features: string[];
  highlighted?: boolean;
}

export interface BillingInvoice {
  id: string;
  date: string;
  planName: string;
  amountUsd: number;
  status: 'paid' | 'pending' | 'demo';
  referenceCode: string;
}

export interface SubscriptionState {
  planId: PlanId;
  billingCycle: BillingCycle;
  renewsAt: string;
  status: 'active' | 'trial' | 'demo';
  updatedAt: string;
}

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
  source: 'mock' | 'api';
}
