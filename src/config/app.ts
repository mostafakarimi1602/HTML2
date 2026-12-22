export const APP_CONFIG = {
  appName: 'NexaControl',
  supportEmail: 'support@nexacontrol.example',
  securityEmail: 'security@nexacontrol.example',
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL || '',
  wsUrl: import.meta.env.VITE_WS_URL || '',
  useMockAdapter: import.meta.env.VITE_USE_MOCK_ADAPTER !== 'false',
  storageKeys: {
    theme: 'nexacontrol_theme',
    language: 'nexacontrol_lang',
    session: 'nexacontrol_session_meta',
    devices: 'nexacontrol_demo_devices',
    activities: 'nexacontrol_demo_activities',
    sessions: 'nexacontrol_demo_sessions',
    subscription: 'nexacontrol_demo_subscription',
    preferences: 'nexacontrol_preferences',
  },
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
