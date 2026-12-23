/**
 * Shared NexaControl authentication policy across the web dashboard,
 * Cloudflare Workers backend, and Android companion application.
 */
export const AUTH_POLICY = {
  registrationChannel: 'android_only',
  websiteMode: 'login_only',
  allowedEmailDomain: 'gmail.com',
  requireEmailVerificationCode: false,
  sharedCredentials: true,
  endpoints: {
    androidRegister: '/api/auth/register',
    login: '/api/auth/login',
    logout: '/api/auth/logout',
    me: '/api/auth/me',
    forgotPassword: '/api/auth/forgot-password',
    resetPassword: '/api/auth/reset-password',
    profile: '/api/account/profile',
    password: '/api/account/password',
    sessions: '/api/account/sessions',
  },
} as const;

const GMAIL_REGEX = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@gmail\.com$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Accepts only valid @gmail.com addresses (rejects subdomains and lookalike domains).
 */
export function isGmailAddress(email: string): boolean {
  const normalized = normalizeEmail(email);
  if (!normalized || normalized.length > 254) return false;
  return GMAIL_REGEX.test(normalized);
}
