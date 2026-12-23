import { AUTH_POLICY, isGmailAddress, normalizeEmail } from '../src/config/authPolicy.ts';
import type { ActiveSessionItem, AuthSession, AuthUser } from '../src/types/index.ts';
import type { Env } from './env.ts';
import {
  dummyVerifyPassword,
  generateId,
  generateOpaqueToken,
  hashPassword,
  maskIp,
  sha256Hex,
  verifyPassword,
} from './crypto.ts';
import {
  errorResponse,
  extractBearerToken,
  getClientIp,
  handleOptions,
  jsonResponse,
  readJsonBody,
} from './http.ts';
import { checkRateLimit } from './rateLimit.ts';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_BLOCK_MS = 15 * 60 * 1000; // 15 minutes

export interface PasswordResetEmailPayload {
  email: string;
  fullName: string;
  token: string;
  expiresAt: string;
  resetUrl: string;
}

export interface AuthHandlerOptions {
  /** Injectable clock for deterministic testing (defaults to Date.now). */
  now?: () => number;
  /** Optional server-side mail hook called when a real reset token is created. */
  onPasswordResetEmail?: (payload: PasswordResetEmailPayload) => Promise<void> | void;
}

interface UserRow {
  id: string;
  full_name: string;
  email: string;
  password_hash: string;
  password_salt: string;
  password_iterations: number;
  registered_via: 'android';
  role: 'owner' | 'admin';
  organization_name: string;
  two_factor_enabled: number;
  created_at: string;
  updated_at: string;
}

interface SessionJoinedRow {
  session_id: string;
  session_user_id: string;
  session_client: 'android' | 'web';
  session_device_label: string;
  session_user_agent: string | null;
  session_ip_masked: string;
  session_created_at: string;
  session_last_seen_at: string;
  session_expires_at: string;
  session_revoked_at: string | null;
  id: string;
  full_name: string;
  email: string;
  registered_via: 'android';
  role: 'owner' | 'admin';
  organization_name: string;
  two_factor_enabled: number;
  created_at: string;
  updated_at: string;
}

interface SessionListRow {
  id: string;
  client: 'android' | 'web';
  device_label: string;
  user_agent: string | null;
  ip_masked: string;
  last_seen_at: string;
}

interface ResetTokenRow {
  id: string;
  user_id: string;
  expires_at: string;
  used_at: string | null;
}

function toAuthUser(row: {
  id: string;
  full_name: string;
  email: string;
  registered_via: 'android';
  role: 'owner' | 'admin';
  organization_name: string;
  two_factor_enabled: number;
  created_at: string;
}): AuthUser {
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    registeredVia: row.registered_via,
    role: row.role,
    organizationName: row.organization_name,
    createdAt: row.created_at,
    twoFactorEnabled: row.two_factor_enabled === 1,
    isDemo: false,
  };
}

function isStrongPassword(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    password.length <= 128 &&
    /\d/.test(password)
  );
}

function deriveDeviceLabel(
  requestedLabel: unknown,
  client: 'android' | 'web',
  userAgent: string
): string {
  if (typeof requestedLabel === 'string') {
    const cleaned = requestedLabel.trim().slice(0, 80);
    if (cleaned.length >= 2) return cleaned;
  }
  if (client === 'android') return 'NexaControl Android App';
  if (/macintosh|mac os/i.test(userAgent)) return 'Web Browser (macOS)';
  if (/windows/i.test(userAgent)) return 'Web Browser (Windows)';
  if (/linux/i.test(userAgent)) return 'Web Browser (Linux)';
  return 'Web Browser';
}

function isBrowserRegistrationRequest(request: Request, bodyClient: unknown): boolean {
  // Enforce centralized AUTH_POLICY: registration is Android-only.
  if (AUTH_POLICY.registrationChannel !== 'android_only') return false;

  const clientHeader = request.headers.get('X-NexaControl-Client')?.trim().toLowerCase();
  if (clientHeader && clientHeader !== 'android') return true;
  if (bodyClient !== 'android') return true;

  // Reject requests carrying browser-origin / Fetch Metadata headers indicating a web page.
  if (request.headers.get('Origin')) return true;
  if (request.headers.get('Sec-Fetch-Site')) return true;
  if (request.headers.get('Sec-Fetch-Mode')) return true;
  return false;
}

async function createSession(
  env: Env,
  user: AuthUser,
  client: 'android' | 'web',
  deviceLabel: string,
  userAgent: string,
  ipMasked: string,
  nowMs: number
): Promise<AuthSession & { token: string }> {
  const token = generateOpaqueToken();
  const tokenHash = await sha256Hex(token);
  const sessionId = generateId('sess');
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();

  await env.DB.prepare(
    `INSERT INTO sessions (
      id, user_id, token_hash, client, device_label, user_agent, ip_masked,
      created_at, last_seen_at, expires_at, revoked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  )
    .bind(
      sessionId,
      user.id,
      tokenHash,
      client,
      deviceLabel,
      userAgent.slice(0, 240),
      ipMasked,
      issuedAt,
      issuedAt,
      expiresAt
    )
    .run();

  return {
    user,
    token,
    tokenType: 'Bearer',
    sessionId,
    issuedAt,
    expiresAt,
  };
}

async function writeAuditLog(
  env: Env,
  userId: string,
  category: 'security' | 'account',
  severity: 'info' | 'warning' | 'critical',
  eventKey: string,
  detailText: string,
  actor: string,
  nowIso: string
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_logs (id, user_id, category, severity, event_key, detail_text, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(generateId('evt'), userId, category, severity, eventKey, detailText.slice(0, 240), actor.slice(0, 120), nowIso)
    .run();
}

async function authenticateRequest(
  request: Request,
  env: Env,
  nowMs: number
): Promise<SessionJoinedRow | null> {
  const rawToken = extractBearerToken(request);
  if (!rawToken) return null;

  const tokenHash = await sha256Hex(rawToken);
  const row = await env.DB.prepare(
    `SELECT
       s.id AS session_id,
       s.user_id AS session_user_id,
       s.client AS session_client,
       s.device_label AS session_device_label,
       s.user_agent AS session_user_agent,
       s.ip_masked AS session_ip_masked,
       s.created_at AS session_created_at,
       s.last_seen_at AS session_last_seen_at,
       s.expires_at AS session_expires_at,
       s.revoked_at AS session_revoked_at,
       u.id,
       u.full_name,
       u.email,
       u.registered_via,
       u.role,
       u.organization_name,
       u.two_factor_enabled,
       u.created_at,
       u.updated_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<SessionJoinedRow>();

  if (!row) return null;
  if (row.session_revoked_at !== null) return null;
  if (Date.parse(row.session_expires_at) <= nowMs) return null;

  return row;
}

function summarizeUserAgent(userAgent: string, client: 'android' | 'web'): string {
  if (client === 'android') return 'Android Client';
  if (/edg\//i.test(userAgent)) return 'Edge';
  if (/chrome\//i.test(userAgent)) return 'Chrome';
  if (/firefox\//i.test(userAgent)) return 'Firefox';
  if (/safari\//i.test(userAgent)) return 'Safari';
  return 'Web Browser';
}

async function listActiveSessions(
  env: Env,
  userId: string,
  currentSessionId: string,
  nowIso: string
): Promise<ActiveSessionItem[]> {
  const result = await env.DB.prepare(
    `SELECT id, client, device_label, user_agent, ip_masked, last_seen_at
     FROM sessions
     WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
     ORDER BY last_seen_at DESC`
  )
    .bind(userId, nowIso)
    .all<SessionListRow>();

  return (result.results || []).map((row) => ({
    id: row.id,
    deviceLabel: row.device_label,
    browser: summarizeUserAgent(row.user_agent ?? '', row.client),
    locationLabel: row.client === 'android' ? 'Android Device' : 'Web Dashboard',
    ipMasked: row.ip_masked,
    lastActiveAt: row.last_seen_at,
    isCurrent: row.id === currentSessionId,
  }));
}

export function createAuthHandler(options: AuthHandlerOptions = {}) {
  const getNow = options.now ?? (() => Date.now());

  return async function handleApiRequest(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return handleOptions(request, env);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const nowMs = getNow();
    const nowIso = new Date(nowMs).toISOString();
    const clientIp = getClientIp(request);
    const ipMasked = maskIp(clientIp);
    const userAgent = request.headers.get('User-Agent') || '';

    // POST /api/auth/register (Android app only, @gmail.com only, no email verification codes)
    if (request.method === 'POST' && pathname === AUTH_POLICY.endpoints.androidRegister) {
      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `register:ip:${clientIp}`,
          maxRequests: 10,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many registration attempts. Please try again later.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }
      const { fullName, email, password, organizationName, client, deviceLabel } = parsed.body;

      if (isBrowserRegistrationRequest(request, client)) {
        return errorResponse(
          request,
          env,
          403,
          'ANDROID_REGISTRATION_ONLY',
          'Account registration is available exclusively inside the NexaControl Android application.'
        );
      }

      const cleanedName = typeof fullName === 'string' ? fullName.trim() : '';
      if (cleanedName.length < 2 || cleanedName.length > 120) {
        return errorResponse(request, env, 400, 'INVALID_FULL_NAME', 'Full name must be between 2 and 120 characters.');
      }

      const normalizedEmail = typeof email === 'string' ? normalizeEmail(email) : '';
      if (!isGmailAddress(normalizedEmail)) {
        return errorResponse(
          request,
          env,
          400,
          'GMAIL_ONLY',
          'Only valid @gmail.com email addresses are allowed for registration.'
        );
      }

      if (!isStrongPassword(password)) {
        return errorResponse(
          request,
          env,
          400,
          'WEAK_PASSWORD',
          'Password must be between 8 and 128 characters and include at least one number.'
        );
      }

      const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?')
        .bind(normalizedEmail)
        .first<{ id: string }>();
      if (existing) {
        return errorResponse(
          request,
          env,
          409,
          'EMAIL_EXISTS',
          'An account with this @gmail.com address already exists.'
        );
      }

      const hashed = await hashPassword(password);
      const userId = generateId('usr');
      const orgName =
        typeof organizationName === 'string' && organizationName.trim().length >= 2
          ? organizationName.trim().slice(0, 120)
          : 'NexaControl Workspace';

      try {
        await env.DB.prepare(
          `INSERT INTO users (
            id, full_name, email, password_hash, password_salt, password_iterations,
            registered_via, role, organization_name, two_factor_enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'android', 'owner', ?, 0, ?, ?)`
        )
          .bind(
            userId,
            cleanedName,
            normalizedEmail,
            hashed.hash,
            hashed.salt,
            hashed.iterations,
            orgName,
            nowIso,
            nowIso
          )
          .run();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('unique')) {
          return errorResponse(
            request,
            env,
            409,
            'EMAIL_EXISTS',
            'An account with this @gmail.com address already exists.'
          );
        }
        return errorResponse(request, env, 500, 'INTERNAL_ERROR', 'Unable to create account.');
      }

      const user: AuthUser = {
        id: userId,
        fullName: cleanedName,
        email: normalizedEmail,
        registeredVia: 'android',
        role: 'owner',
        organizationName: orgName,
        createdAt: nowIso,
        twoFactorEnabled: false,
        isDemo: false,
      };

      const label = deriveDeviceLabel(deviceLabel, 'android', userAgent);
      const session = await createSession(env, user, 'android', label, userAgent, ipMasked, nowMs);
      await writeAuditLog(
        env,
        userId,
        'account',
        'info',
        'accountRegistered',
        `Account registered via Android app (${normalizedEmail})`,
        cleanedName,
        nowIso
      );

      return jsonResponse(request, env, session, 201);
    }

    // POST /api/auth/login (shared credentials for Android and website)
    if (request.method === 'POST' && pathname === AUTH_POLICY.endpoints.login) {
      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `login:ip:${clientIp}`,
          maxRequests: 20,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many sign-in attempts. Please try again later.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }
      const { email, password, client, deviceLabel } = parsed.body;
      const normalizedEmail = typeof email === 'string' ? normalizeEmail(email) : '';

      if (!isGmailAddress(normalizedEmail)) {
        return errorResponse(
          request,
          env,
          400,
          'GMAIL_ONLY',
          'Only valid @gmail.com accounts registered via the Android app are accepted.'
        );
      }

      if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
        return errorResponse(request, env, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const emailLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `login:ip_email:${clientIp}:${normalizedEmail}`,
          maxRequests: 8,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!emailLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many sign-in attempts for this account. Please try again later.',
          { 'Retry-After': String(emailLimit.retryAfterSeconds) }
        );
      }

      const userRow = await env.DB.prepare(
        `SELECT id, full_name, email, password_hash, password_salt, password_iterations,
                registered_via, role, organization_name, two_factor_enabled, created_at, updated_at
         FROM users WHERE email = ?`
      )
        .bind(normalizedEmail)
        .first<UserRow>();

      if (!userRow) {
        await dummyVerifyPassword(password);
        return errorResponse(request, env, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const validPassword = await verifyPassword(
        password,
        userRow.password_hash,
        userRow.password_salt,
        userRow.password_iterations
      );
      if (!validPassword) {
        return errorResponse(request, env, 401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
      }

      const sessionClient: 'android' | 'web' = client === 'android' ? 'android' : 'web';
      const user = toAuthUser(userRow);
      const label = deriveDeviceLabel(deviceLabel, sessionClient, userAgent);
      const session = await createSession(env, user, sessionClient, label, userAgent, ipMasked, nowMs);

      await writeAuditLog(
        env,
        user.id,
        'account',
        'info',
        'accountSignIn',
        `Signed in via ${sessionClient} client`,
        user.fullName,
        nowIso
      );

      return jsonResponse(request, env, session, 200);
    }

    // GET /api/auth/me (validate active Bearer session, return current user only)
    if (request.method === 'GET' && pathname === AUTH_POLICY.endpoints.me) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      await env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ? AND user_id = ?')
        .bind(nowIso, auth.session_id, auth.session_user_id)
        .run();

      const responseSession: AuthSession = {
        user: toAuthUser(auth),
        tokenType: 'Bearer',
        sessionId: auth.session_id,
        issuedAt: auth.session_created_at,
        expiresAt: auth.session_expires_at,
      };
      return jsonResponse(request, env, responseSession, 200);
    }

    // POST /api/auth/logout (revoke current session)
    if (request.method === 'POST' && pathname === AUTH_POLICY.endpoints.logout) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ?')
        .bind(nowIso, auth.session_id, auth.session_user_id)
        .run();

      await writeAuditLog(
        env,
        auth.session_user_id,
        'account',
        'info',
        'accountSignOut',
        `Signed out from ${auth.session_client} session`,
        auth.full_name,
        nowIso
      );

      return jsonResponse(request, env, { ok: true }, 200);
    }

    // POST /api/auth/forgot-password (generic response; never leaks account existence or token)
    if (request.method === 'POST' && pathname === AUTH_POLICY.endpoints.forgotPassword) {
      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `forgot:ip:${clientIp}`,
          maxRequests: 10,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many reset requests. Please try again later.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }
      const normalizedEmail = typeof parsed.body.email === 'string' ? normalizeEmail(parsed.body.email) : '';
      if (!isGmailAddress(normalizedEmail)) {
        return errorResponse(request, env, 400, 'GMAIL_ONLY', 'Please enter a valid @gmail.com address.');
      }

      const emailLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `forgot:email:${normalizedEmail}`,
          maxRequests: 5,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!emailLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many reset requests for this address. Please try again later.',
          { 'Retry-After': String(emailLimit.retryAfterSeconds) }
        );
      }

      const userRow = await env.DB.prepare('SELECT id, full_name, email FROM users WHERE email = ?')
        .bind(normalizedEmail)
        .first<{ id: string; full_name: string; email: string }>();

      if (userRow) {
        const rawResetToken = generateOpaqueToken();
        const resetTokenHash = await sha256Hex(rawResetToken);
        const expiresAt = new Date(nowMs + RESET_TOKEN_TTL_MS).toISOString();

        await env.DB.batch([
          env.DB.prepare(
            'UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL'
          ).bind(nowIso, userRow.id),
          env.DB.prepare(
            `INSERT INTO password_reset_tokens (id, user_id, token_hash, created_at, expires_at, used_at)
             VALUES (?, ?, ?, ?, ?, NULL)`
          ).bind(generateId('rst'), userRow.id, resetTokenHash, nowIso, expiresAt),
        ]);

        if (options.onPasswordResetEmail) {
          const base = (env.APP_BASE_URL || new URL(request.url).origin).replace(/\/+$/, '');
          await options.onPasswordResetEmail({
            email: userRow.email,
            fullName: userRow.full_name,
            token: rawResetToken,
            expiresAt,
            resetUrl: `${base}/reset-password?token=${encodeURIComponent(rawResetToken)}`,
          });
        }
      }

      return jsonResponse(
        request,
        env,
        {
          queued: true,
          message: 'If an account matches this @gmail.com address, password reset instructions have been queued.',
        },
        200
      );
    }

    // POST /api/auth/reset-password (single-use hashed token, revokes all active sessions)
    if (request.method === 'POST' && pathname === AUTH_POLICY.endpoints.resetPassword) {
      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `reset:ip:${clientIp}`,
          maxRequests: 10,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many reset attempts. Please try again later.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }
      const { token, newPassword } = parsed.body;
      if (typeof token !== 'string' || token.trim().length < 20 || token.trim().length > 256) {
        return errorResponse(request, env, 400, 'INVALID_RESET_TOKEN', 'Reset token is invalid or expired.');
      }
      if (!isStrongPassword(newPassword)) {
        return errorResponse(
          request,
          env,
          400,
          'WEAK_PASSWORD',
          'Password must be between 8 and 128 characters and include at least one number.'
        );
      }

      const tokenHash = await sha256Hex(token.trim());
      const resetRow = await env.DB.prepare(
        `SELECT id, user_id, expires_at, used_at
         FROM password_reset_tokens
         WHERE token_hash = ?`
      )
        .bind(tokenHash)
        .first<ResetTokenRow>();

      if (!resetRow || resetRow.used_at !== null || Date.parse(resetRow.expires_at) <= nowMs) {
        return errorResponse(request, env, 400, 'INVALID_RESET_TOKEN', 'Reset token is invalid or expired.');
      }

      const hashed = await hashPassword(newPassword);
      const batchResults = await env.DB.batch([
        env.DB.prepare(
          'UPDATE password_reset_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL'
        ).bind(nowIso, resetRow.id),
        env.DB.prepare(
          `UPDATE users
           SET password_hash = ?, password_salt = ?, password_iterations = ?, updated_at = ?
           WHERE id = ?`
        ).bind(hashed.hash, hashed.salt, hashed.iterations, nowIso, resetRow.user_id),
        env.DB.prepare(
          'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL'
        ).bind(nowIso, resetRow.user_id),
        env.DB.prepare(
          `INSERT INTO audit_logs (id, user_id, category, severity, event_key, detail_text, actor, created_at)
           VALUES (?, ?, 'security', 'warning', 'passwordReset', 'Password reset completed and active sessions revoked', 'Password Recovery', ?)`
        ).bind(generateId('evt'), resetRow.user_id, nowIso),
      ]);

      if ((batchResults[0]?.meta?.changes ?? 0) === 0) {
        return errorResponse(request, env, 400, 'INVALID_RESET_TOKEN', 'Reset token has already been used.');
      }

      return jsonResponse(request, env, { updated: true }, 200);
    }

    // PATCH /api/account/profile (authenticated user only)
    if (request.method === 'PATCH' && pathname === AUTH_POLICY.endpoints.profile) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      const nextName =
        typeof parsed.body.fullName === 'string' ? parsed.body.fullName.trim() : auth.full_name;
      if (nextName.length < 2 || nextName.length > 120) {
        return errorResponse(request, env, 400, 'INVALID_FULL_NAME', 'Full name must be between 2 and 120 characters.');
      }

      const nextOrg =
        typeof parsed.body.organizationName === 'string' && parsed.body.organizationName.trim().length > 0
          ? parsed.body.organizationName.trim().slice(0, 120)
          : auth.organization_name;
      const nextTwoFactor =
        typeof parsed.body.twoFactorEnabled === 'boolean'
          ? parsed.body.twoFactorEnabled
            ? 1
            : 0
          : auth.two_factor_enabled;

      await env.DB.prepare(
        `UPDATE users
         SET full_name = ?, organization_name = ?, two_factor_enabled = ?, updated_at = ?
         WHERE id = ?`
      )
        .bind(nextName, nextOrg, nextTwoFactor, nowIso, auth.session_user_id)
        .run();

      const updatedSession: AuthSession = {
        user: {
          id: auth.id,
          fullName: nextName,
          email: auth.email,
          registeredVia: auth.registered_via,
          role: auth.role,
          organizationName: nextOrg,
          createdAt: auth.created_at,
          twoFactorEnabled: nextTwoFactor === 1,
          isDemo: false,
        },
        tokenType: 'Bearer',
        sessionId: auth.session_id,
        issuedAt: auth.session_created_at,
        expiresAt: auth.session_expires_at,
      };
      return jsonResponse(request, env, updatedSession, 200);
    }

    // POST /api/account/password (change password for authenticated user; revokes other sessions)
    if (request.method === 'POST' && pathname === AUTH_POLICY.endpoints.password) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      const { currentPassword, newPassword } = parsed.body;
      if (typeof currentPassword !== 'string' || !currentPassword) {
        return errorResponse(request, env, 400, 'CURRENT_PASSWORD_REQUIRED', 'Current password is required.');
      }
      if (!isStrongPassword(newPassword)) {
        return errorResponse(
          request,
          env,
          400,
          'WEAK_PASSWORD',
          'Password must be between 8 and 128 characters and include at least one number.'
        );
      }

      const userRow = await env.DB.prepare(
        'SELECT password_hash, password_salt, password_iterations FROM users WHERE id = ?'
      )
        .bind(auth.session_user_id)
        .first<{ password_hash: string; password_salt: string; password_iterations: number }>();

      if (!userRow) {
        return errorResponse(request, env, 404, 'USER_NOT_FOUND', 'Account not found.');
      }

      const matches = await verifyPassword(
        currentPassword,
        userRow.password_hash,
        userRow.password_salt,
        userRow.password_iterations
      );
      if (!matches) {
        return errorResponse(request, env, 401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
      }

      const hashed = await hashPassword(newPassword);
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE users
           SET password_hash = ?, password_salt = ?, password_iterations = ?, updated_at = ?
           WHERE id = ?`
        ).bind(hashed.hash, hashed.salt, hashed.iterations, nowIso, auth.session_user_id),
        env.DB.prepare(
          'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL'
        ).bind(nowIso, auth.session_user_id, auth.session_id),
      ]);

      await writeAuditLog(
        env,
        auth.session_user_id,
        'security',
        'warning',
        'passwordChanged',
        'Password updated and other active sessions revoked',
        auth.full_name,
        nowIso
      );

      return jsonResponse(request, env, { updated: true }, 200);
    }

    // GET /api/account/sessions (only current user's active sessions)
    if (request.method === 'GET' && pathname === AUTH_POLICY.endpoints.sessions) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      const sessions = await listActiveSessions(env, auth.session_user_id, auth.session_id, nowIso);
      return jsonResponse(request, env, sessions, 200);
    }

    // DELETE /api/account/sessions/:id (strictly scoped to current user)
    if (request.method === 'DELETE' && pathname.startsWith(`${AUTH_POLICY.endpoints.sessions}/`)) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      const targetSessionId = pathname.slice(AUTH_POLICY.endpoints.sessions.length + 1);
      if (!/^sess_[a-f0-9]{16,64}$/.test(targetSessionId)) {
        return errorResponse(request, env, 400, 'INVALID_SESSION_ID', 'Invalid session identifier.');
      }

      const result = await env.DB.prepare(
        'UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL'
      )
        .bind(nowIso, targetSessionId, auth.session_user_id)
        .run();

      if ((result.meta?.changes ?? 0) === 0) {
        return errorResponse(request, env, 404, 'SESSION_NOT_FOUND', 'Active session not found.');
      }

      const sessions = await listActiveSessions(env, auth.session_user_id, auth.session_id, nowIso);
      return jsonResponse(request, env, sessions, 200);
    }

    // DELETE /api/account (delete only authenticated user; cascades to sessions, tokens, logs)
    if (request.method === 'DELETE' && pathname === '/api/account') {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session token is required.');
      }

      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(auth.session_user_id).run();
      return jsonResponse(request, env, { deleted: true }, 200);
    }

    return errorResponse(request, env, 404, 'NOT_FOUND', 'API endpoint not found.');
  };
}

export const handleAuthRequest = createAuthHandler();
