/**
 * Web Crypto helpers compatible with Cloudflare Workers and Node.js 22+.
 * Uses PBKDF2-SHA256 (100,000 iterations — Cloudflare Workers Web Crypto limit)
 * with a unique 16-byte random salt per password and constant-time comparison.
 */

export const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const DERIVED_KEY_BITS = 256;
const OPAQUE_TOKEN_BYTES = 32;

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Constant-time byte array equality check. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export interface PasswordHashRecord {
  hash: string;
  salt: string;
  iterations: number;
}

async function derivePbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  // Copy into a fresh ArrayBuffer-backed Uint8Array for strict TS BufferSource compatibility
  const saltBuffer = new Uint8Array(salt.byteLength);
  saltBuffer.set(salt);

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBuffer,
      iterations,
    },
    keyMaterial,
    DERIVED_KEY_BITS
  );

  return new Uint8Array(derivedBits);
}

export async function hashPassword(password: string): Promise<PasswordHashRecord> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS);
  return {
    hash: bytesToHex(derived),
    salt: bytesToHex(salt),
    iterations: PBKDF2_ITERATIONS,
  };
}

export async function verifyPassword(
  password: string,
  expectedHashHex: string,
  saltHex: string,
  iterations: number
): Promise<boolean> {
  const expected = hexToBytes(expectedHashHex);
  const salt = hexToBytes(saltHex);
  if (!expected || !salt || !Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) {
    return false;
  }
  const actual = await derivePbkdf2(password, salt, iterations);
  return constantTimeEqual(actual, expected);
}

const DUMMY_SALT_HEX = '00112233445566778899aabbccddeeff';
const DUMMY_HASH_HEX = '0'.repeat(64);

/** Runs a real PBKDF2 derivation to reduce timing differences when an account does not exist. */
export async function dummyVerifyPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_HASH_HEX, DUMMY_SALT_HEX, PBKDF2_ITERATIONS);
}

/** Generates a 256-bit cryptographically random URL-safe opaque token. */
export function generateOpaqueToken(): string {
  const bytes = new Uint8Array(OPAQUE_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/** SHA-256 hex digest used to store session tokens and password reset tokens safely in D1. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Derives a session-bound CSRF token from the raw session token (held only in
 * the HttpOnly cookie on the browser) and session ID. Cannot be forged cross-site.
 */
export async function deriveCsrfToken(rawSessionToken: string, sessionId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(`nexacontrol-csrf-v1:${rawSessionToken}:${sessionId}`)
  );
  return bytesToBase64Url(new Uint8Array(digest));
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const ab = textEncoder.encode(a);
  const bb = textEncoder.encode(b);
  return constantTimeEqual(ab, bb);
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function maskIp(ip: string): string {
  const trimmed = ip.trim();
  if (!trimmed || trimmed === 'unknown') return 'unknown';
  if (trimmed.includes('.')) {
    const parts = trimmed.split('.');
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
    }
  }
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').filter(Boolean);
    return `${parts.slice(0, 3).join(':')}::`;
  }
  return 'masked';
}
