export const APP_CONFIG = {
  appName: 'NexaControl',
  supportEmail: 'support@nexacontrol.example',
  securityEmail: 'security@nexacontrol.example',
  apiBaseUrl: typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_API_BASE_URL || '' : '',
  wsUrl: typeof import.meta.env !== 'undefined' ? import.meta.env.VITE_WS_URL || '' : '',
  storageKeys: {
    theme: 'nexacontrol_theme',
    language: 'nexacontrol_lang',
    preferences: 'nexacontrol_preferences',
  },
  obsoleteStorageKeys: [
    'nexacontrol_session_meta',
    'nexacontrol_demo_devices',
    'nexacontrol_demo_activities',
    'nexacontrol_demo_sessions',
    'nexacontrol_demo_subscription',
  ] as const,
  images: {
    heroWorkspace: '/src/assets/images/hero_nexacontrol_workspace_1797973126600.jpg',
    securityVisual: '/src/assets/images/security_architecture_visual_1797973128809.jpg',
    devicePairing: '/src/assets/images/device_pairing_studio_1797973127243.jpg',
  },
  cloudflarePlan: {
    compute: 'Cloudflare Workers',
    database: 'Cloudflare D1',
    storage: 'Cloudflare R2',
    realtime: 'Durable Objects / WebSocket',
  },
} as const;
