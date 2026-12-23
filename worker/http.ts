import type { Env } from './env';

export const SESSION_COOKIE_NAME = 'nexacontrol_session';
export const SESSION_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

const MAX_COOKIE_HEADER_BYTES = 4096;
const SESSION_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
};

function parseAllowedOrigins(env: Env): string[] {
  if (!env.ALLOWED_ORIGINS) return [];
  return env.ALLOWED_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '*');
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

export function shouldUseSecureCookie(request: Request, env: Env): boolean {
  if (env.ENVIRONMENT === 'production') return true;
  const forwardedProto = request.headers.get('X-Forwarded-Proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  try {
    const parsed = new URL(request.url);
    if (parsed.protocol === 'https:') return true;
    // Allow non-Secure cookies only for local loopback HTTP development.
    if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) {
      return false;
    }
  } catch {
    // Fall back to Secure on malformed URLs
  }
  return true;
}

export function buildSessionCookie(
  token: string,
  expiresAtIso: string,
  request: Request,
  env: Env
): string {
  const expires = new Date(expiresAtIso).toUTCString();
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${SESSION_COOKIE_MAX_AGE_SECONDS}`,
    `Expires=${expires}`,
  ];
  if (shouldUseSecureCookie(request, env)) {
    parts.splice(2, 0, 'Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(request: Request, env: Env): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (shouldUseSecureCookie(request, env)) {
    parts.splice(2, 0, 'Secure');
  }
  return parts.join('; ');
}

export function getCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin) return {};

  try {
    const requestOrigin = new URL(request.url).origin;
    const allowedOrigins = parseAllowedOrigins(env);
    if (origin === requestOrigin || allowedOrigins.includes(origin)) {
      return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-CSRF-Token, X-NexaControl-Client',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      };
    }
  } catch {
    // Malformed URL/origin — omit CORS headers
  }
  return {};
}

/**
 * Strictly validates that the request's Origin (or Referer when Origin is absent)
 * matches either the request origin or an explicit entry in ALLOWED_ORIGINS.
 */
export function isTrustedOrigin(request: Request, env: Env): boolean {
  const secFetchSite = request.headers.get('Sec-Fetch-Site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }

  let requestOrigin: string;
  try {
    requestOrigin = new URL(request.url).origin;
  } catch {
    return false;
  }
  const allowedOrigins = parseAllowedOrigins(env);
  const matchesAllowlist = (candidate: string): boolean =>
    candidate === requestOrigin || allowedOrigins.includes(candidate);

  const origin = request.headers.get('Origin');
  if (origin) {
    return origin !== 'null' && matchesAllowlist(origin.trim());
  }

  const referer = request.headers.get('Referer');
  if (referer) {
    try {
      const refererOrigin = new URL(referer).origin;
      return matchesAllowlist(refererOrigin);
    } catch {
      return false;
    }
  }

  return false;
}

export function jsonResponse(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    ...SECURITY_HEADERS,
    ...getCorsHeaders(request, env),
    ...extraHeaders,
  });
  return new Response(JSON.stringify(data), { status, headers });
}

export function errorResponse(
  request: Request,
  env: Env,
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {}
): Response {
  return jsonResponse(request, env, { error: { code, message } }, status, extraHeaders);
}

export function handleOptions(request: Request, env: Env): Response {
  const headers = new Headers({
    ...SECURITY_HEADERS,
    ...getCorsHeaders(request, env),
  });
  return new Response(null, { status: 204, headers });
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) return cfIp.trim();
  return 'unknown';
}

export type JsonReadResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; code: string; message: string };

export async function readJsonBody(request: Request, maxBytes = 16_384): Promise<JsonReadResult> {
  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return {
      ok: false,
      status: 415,
      code: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Content-Type must be application/json.',
    };
  }

  const contentLength = request.headers.get('Content-Length');
  if (contentLength && Number(contentLength) > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds the maximum allowed size.',
    };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_JSON',
      message: 'Unable to read request body.',
    };
  }

  if (rawText.length > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds the maximum allowed size.',
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_JSON',
        message: 'Request body must be a JSON object.',
      };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_JSON',
      message: 'Malformed JSON body.',
    };
  }
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+([A-Za-z0-9_-]{20,256})$/);
  return match ? match[1] : null;
}

export type SessionCookieResult =
  | { state: 'missing' }
  | { state: 'invalid' }
  | { state: 'present'; token: string };

/**
 * Strictly extracts and validates the HttpOnly browser session cookie.
 * Rejects oversized Cookie headers, duplicate cookie names, and malformed tokens.
 */
export function extractSessionCookie(request: Request): SessionCookieResult {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return { state: 'missing' };
  if (cookieHeader.length > MAX_COOKIE_HEADER_BYTES) return { state: 'invalid' };

  const matches: string[] = [];
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) continue;
    const name = pair.slice(0, eqIndex).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const value = pair.slice(eqIndex + 1).trim();
    matches.push(value);
  }

  if (matches.length === 0) return { state: 'missing' };
  if (matches.length > 1) return { state: 'invalid' };

  const token = matches[0];
  if (!SESSION_TOKEN_REGEX.test(token)) return { state: 'invalid' };
  return { state: 'present', token };
}

export type AuthCredential =
  | { kind: 'bearer'; token: string }
  | { kind: 'cookie'; token: string }
  | { kind: 'invalid' }
  | null;

/**
 * Separates Android Bearer authentication from browser HttpOnly cookie authentication.
 * Browser cookies are never accepted when the client declares itself as Android
 * or when an Authorization header is supplied.
 */
export function extractAuthCredential(request: Request): AuthCredential {
  const authHeader = request.headers.get('Authorization');
  if (authHeader !== null) {
    const bearer = extractBearerToken(request);
    return bearer ? { kind: 'bearer', token: bearer } : { kind: 'invalid' };
  }

  const clientHeader = request.headers.get('X-NexaControl-Client')?.trim().toLowerCase();
  if (clientHeader === 'android') {
    return null;
  }

  const cookie = extractSessionCookie(request);
  if (cookie.state === 'present') {
    return { kind: 'cookie', token: cookie.token };
  }
  if (cookie.state === 'invalid') {
    return { kind: 'invalid' };
  }
  return null;
}
