import { APP_CONFIG } from '../config/app';
import type {
  ActiveSessionItem,
  ActivityEvent,
  BillingInvoice,
  ManagedDevice,
  SubscriptionPlan,
  SubscriptionState,
} from '../types';

const now = Date.now();
const minAgo = (m: number) => new Date(now - m * 60000).toISOString();
const dayAgo = (d: number) => new Date(now - d * 86400000).toISOString();

export function createSeedDevices(): ManagedDevice[] {
  return [
    {
      id: 'dev_pixel8_support',
      name: 'Support Desk Pixel 8',
      model: 'Pixel 8 Pro',
      manufacturer: 'Google',
      androidVersion: 'Android 15',
      appClientVersion: '1.2.0-preview',
      status: 'online',
      lastConnectedAt: minAgo(3),
      pairedAt: dayAgo(18),
      batteryLevel: 84,
      isCharging: false,
      connectionType: 'wifi',
      ownerLabel: 'Field Support · Sara Moradi',
      pairingCodeUsed: 'NXC4-91PL',
      isDemo: true,
      consentPolicy: {
        requirePromptPerSession: true,
        showPersistentNotification: true,
        allowUnattendedAccess: false,
      },
      capabilities: {
        screenMirroring: {
          status: 'connected',
          permissionName: 'MediaProjection',
          lastCheckedAt: minAgo(4),
          requiresLiveSession: true,
          ownerConsentGranted: true,
          noteKey: 'screen_ready',
        },
        location: {
          status: 'awaiting_permission',
          permissionName: 'ACCESS_FINE_LOCATION',
          lastCheckedAt: minAgo(18),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'location_awaiting',
        },
        camera: {
          status: 'awaiting_permission',
          permissionName: 'CAMERA',
          lastCheckedAt: minAgo(45),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'camera_awaiting',
        },
        contacts: {
          status: 'connected',
          permissionName: 'READ_CONTACTS',
          lastCheckedAt: minAgo(62),
          requiresLiveSession: false,
          ownerConsentGranted: true,
          noteKey: 'contacts_ready',
        },
        sms: {
          status: 'unavailable',
          permissionName: 'READ_SMS',
          lastCheckedAt: dayAgo(2),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'sms_unavailable',
        },
        gallery: {
          status: 'connected',
          permissionName: 'Photo Picker (Scoped)',
          lastCheckedAt: minAgo(25),
          requiresLiveSession: false,
          ownerConsentGranted: true,
          noteKey: 'gallery_ready',
        },
        files: {
          status: 'awaiting_permission',
          permissionName: 'Storage Access Framework (SAF)',
          lastCheckedAt: dayAgo(1),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'files_awaiting',
        },
        appNotifications: {
          status: 'connected',
          permissionName: 'NotificationListenerService',
          lastCheckedAt: minAgo(6),
          requiresLiveSession: false,
          ownerConsentGranted: true,
          noteKey: 'notif_ready',
        },
      },
    },
    {
      id: 'dev_galaxy_s24',
      name: 'Logistics Galaxy S24',
      model: 'Galaxy S24',
      manufacturer: 'Samsung',
      androidVersion: 'Android 14',
      appClientVersion: '1.2.0-preview',
      status: 'online',
      lastConnectedAt: minAgo(11),
      pairedAt: dayAgo(31),
      batteryLevel: 62,
      isCharging: true,
      connectionType: 'cellular',
      ownerLabel: 'Warehouse Ops · Reza Karimi',
      pairingCodeUsed: 'NXC8-42KM',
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
          lastCheckedAt: minAgo(14),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'screen_awaiting',
        },
        location: {
          status: 'connected',
          permissionName: 'ACCESS_FINE_LOCATION',
          lastCheckedAt: minAgo(11),
          requiresLiveSession: false,
          ownerConsentGranted: true,
          noteKey: 'location_ready',
        },
        camera: {
          status: 'awaiting_permission',
          permissionName: 'CAMERA',
          lastCheckedAt: dayAgo(1),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'camera_awaiting',
        },
        contacts: {
          status: 'awaiting_permission',
          permissionName: 'READ_CONTACTS',
          lastCheckedAt: dayAgo(3),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'contacts_awaiting',
        },
        sms: {
          status: 'awaiting_permission',
          permissionName: 'READ_SMS',
          lastCheckedAt: dayAgo(5),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'sms_awaiting',
        },
        gallery: {
          status: 'awaiting_permission',
          permissionName: 'Photo Picker (Scoped)',
          lastCheckedAt: dayAgo(2),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'gallery_awaiting',
        },
        files: {
          status: 'connected',
          permissionName: 'Storage Access Framework (SAF)',
          lastCheckedAt: minAgo(40),
          requiresLiveSession: false,
          ownerConsentGranted: true,
          noteKey: 'files_ready',
        },
        appNotifications: {
          status: 'awaiting_permission',
          permissionName: 'NotificationListenerService',
          lastCheckedAt: dayAgo(1),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'notif_awaiting',
        },
      },
    },
    {
      id: 'dev_tablet_tab_s9',
      name: 'Reception Tab S9',
      model: 'Galaxy Tab S9',
      manufacturer: 'Samsung',
      androidVersion: 'Android 14',
      appClientVersion: '1.1.4-preview',
      status: 'offline',
      lastConnectedAt: dayAgo(1),
      pairedAt: dayAgo(52),
      batteryLevel: null,
      isCharging: null,
      connectionType: 'unknown',
      ownerLabel: 'Front Desk · Mina Hosseini',
      pairingCodeUsed: 'NXC2-77DR',
      isDemo: true,
      consentPolicy: {
        requirePromptPerSession: true,
        showPersistentNotification: true,
        allowUnattendedAccess: false,
      },
      capabilities: {
        screenMirroring: {
          status: 'unavailable',
          permissionName: 'MediaProjection',
          lastCheckedAt: dayAgo(1),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'screen_awaiting',
        },
        location: {
          status: 'unavailable',
          permissionName: 'ACCESS_FINE_LOCATION',
          lastCheckedAt: dayAgo(1),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'location_unavailable',
        },
        camera: {
          status: 'unavailable',
          permissionName: 'CAMERA',
          lastCheckedAt: dayAgo(1),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'camera_unavailable',
        },
        contacts: {
          status: 'awaiting_permission',
          permissionName: 'READ_CONTACTS',
          lastCheckedAt: dayAgo(7),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'contacts_awaiting',
        },
        sms: {
          status: 'unavailable',
          permissionName: 'READ_SMS',
          lastCheckedAt: dayAgo(10),
          requiresLiveSession: true,
          ownerConsentGranted: false,
          noteKey: 'sms_unavailable',
        },
        gallery: {
          status: 'awaiting_permission',
          permissionName: 'Photo Picker (Scoped)',
          lastCheckedAt: dayAgo(4),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'gallery_awaiting',
        },
        files: {
          status: 'awaiting_permission',
          permissionName: 'Storage Access Framework (SAF)',
          lastCheckedAt: dayAgo(4),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'files_awaiting',
        },
        appNotifications: {
          status: 'awaiting_permission',
          permissionName: 'NotificationListenerService',
          lastCheckedAt: dayAgo(3),
          requiresLiveSession: false,
          ownerConsentGranted: false,
          noteKey: 'notif_awaiting',
        },
      },
    },
  ];
}

export function createSeedActivities(): ActivityEvent[] {
  return [
    {
      id: 'act_01',
      deviceId: 'dev_pixel8_support',
      deviceName: 'Support Desk Pixel 8',
      category: 'connection',
      severity: 'info',
      titleKey: 'sessionConnected',
      detailText: 'MediaProjection consent dialog confirmed (demo)',
      actor: 'Sara Moradi',
      timestamp: minAgo(3),
      isDemo: true,
    },
    {
      id: 'act_02',
      deviceId: 'dev_galaxy_s24',
      deviceName: 'Logistics Galaxy S24',
      category: 'permission',
      severity: 'info',
      titleKey: 'permissionRequested',
      detailText: 'MediaProjection requested by support console',
      actor: 'Workspace Owner',
      timestamp: minAgo(14),
      isDemo: true,
    },
    {
      id: 'act_03',
      deviceId: 'dev_pixel8_support',
      deviceName: 'Support Desk Pixel 8',
      category: 'security',
      severity: 'info',
      titleKey: 'policyUpdated',
      detailText: 'Persistent notification enforcement confirmed',
      actor: 'Workspace Owner',
      timestamp: minAgo(58),
      isDemo: true,
    },
    {
      id: 'act_04',
      deviceId: 'dev_tablet_tab_s9',
      deviceName: 'Reception Tab S9',
      category: 'connection',
      severity: 'warning',
      titleKey: 'sessionDisconnected',
      detailText: 'Owner ended session from Android notification shade',
      actor: 'Mina Hosseini',
      timestamp: dayAgo(1),
      isDemo: true,
    },
    {
      id: 'act_05',
      deviceId: 'dev_pixel8_support',
      deviceName: 'Support Desk Pixel 8',
      category: 'pairing',
      severity: 'info',
      titleKey: 'devicePaired',
      detailText: 'Code NXC4-91PL accepted on Android 15',
      actor: 'Sara Moradi',
      timestamp: dayAgo(18),
      isDemo: true,
    },
    {
      id: 'act_06',
      deviceId: null,
      deviceName: null,
      category: 'account',
      severity: 'info',
      titleKey: 'accountSignIn',
      detailText: 'Web dashboard preview session initialized',
      actor: 'Workspace Owner',
      timestamp: minAgo(1),
      isDemo: true,
    },
  ];
}

export function createSeedSessions(): ActiveSessionItem[] {
  return [
    {
      id: 'sess_current',
      deviceLabel: 'Current Browser Workspace',
      browser: 'Chromium Desktop',
      locationLabel: 'Local preview session',
      ipMasked: '127.0.x.x',
      lastActiveAt: minAgo(0),
      isCurrent: true,
    },
    {
      id: 'sess_mobile_demo',
      deviceLabel: 'Android Companion (Sample)',
      browser: 'NexaControl App 1.2',
      locationLabel: 'Frankfurt, DE (Demo)',
      ipMasked: '185.22.x.x',
      lastActiveAt: minAgo(28),
      isCurrent: false,
    },
  ];
}

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'free',
    monthlyPriceUsd: 0,
    annualPriceUsd: 0,
    maxDevices: 'upTo3',
    retentionDays: 7,
    teamSeats: 'oneSeat',
    features: ['free1', 'free2', 'free3', 'free4'],
  },
  {
    id: 'pro',
    monthlyPriceUsd: 19,
    annualPriceUsd: 15,
    maxDevices: 'upTo25',
    retentionDays: 90,
    teamSeats: 'fiveSeats',
    features: ['pro1', 'pro2', 'pro3', 'pro4'],
    highlighted: true,
  },
  {
    id: 'business',
    monthlyPriceUsd: 69,
    annualPriceUsd: 55,
    maxDevices: 'upTo250',
    retentionDays: 365,
    teamSeats: 'unlimitedSeats',
    features: ['biz1', 'biz2', 'biz3', 'biz4'],
  },
];

export const SAMPLE_INVOICES: BillingInvoice[] = [
  {
    id: 'inv_2026_12',
    date: dayAgo(12),
    planName: 'Pro (Placeholder)',
    amountUsd: 19,
    status: 'demo',
    referenceCode: 'NXC-INV-202612',
  },
  {
    id: 'inv_2026_11',
    date: dayAgo(42),
    planName: 'Pro (Placeholder)',
    amountUsd: 19,
    status: 'demo',
    referenceCode: 'NXC-INV-202611',
  },
  {
    id: 'inv_2026_10',
    date: dayAgo(72),
    planName: 'Free',
    amountUsd: 0,
    status: 'demo',
    referenceCode: 'NXC-INV-202610',
  },
];

export function defaultSubscription(): SubscriptionState {
  return {
    planId: 'pro',
    billingCycle: 'monthly',
    renewsAt: new Date(now + 18 * 86400000).toISOString(),
    status: 'demo',
    updatedAt: minAgo(120),
  };
}

export function readStorage<T>(key: string, fallback: () => T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      const seeded = fallback();
      localStorage.setItem(key, JSON.stringify(seeded));
      return seeded;
    }
    return JSON.parse(raw) as T;
  } catch {
    return fallback();
  }
}

export function writeStorage<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in restricted browsing contexts
  }
}

export function generatePairingCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let partA = '';
  let partB = '';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < 4; i++) {
    partA += chars[bytes[i] % chars.length];
    partB += chars[bytes[i + 4] % chars.length];
  }
  return `${partA}-${partB}`;
}

export function clearAllDemoData(): void {
  Object.values(APP_CONFIG.storageKeys).forEach((key) => {
    if (key !== APP_CONFIG.storageKeys.theme && key !== APP_CONFIG.storageKeys.language) {
      try {
        localStorage.removeItem(key);
      } catch {
        // Ignore
      }
    }
  });
}
