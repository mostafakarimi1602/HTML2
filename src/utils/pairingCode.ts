import type { PairingCodeResponse } from '../services/deviceService';

export const PAIRING_HINT_MAX_LENGTH = 80;
export const DEFAULT_PAIRING_TTL_SECONDS = 600;

export type PairingErrorKind =
  | 'unauthorized'
  | 'csrf'
  | 'rateLimited'
  | 'validation'
  | 'network'
  | 'unavailable'
  | 'unexpected';

export interface PairingHintsInput {
  deviceNameHint?: string;
  ownerLabelHint?: string;
}

export type NormalizedPairingHintsResult =
  | { ok: true; body: { deviceNameHint?: string; ownerLabelHint?: string } }
  | { ok: false; code: 'VALIDATION_ERROR'; message: string };

/**
 * Trims optional pairing hints, enforces the backend 80-character limit,
 * and omits empty values from the JSON payload.
 */
export function normalizePairingHints(input?: PairingHintsInput): NormalizedPairingHintsResult {
  const body: { deviceNameHint?: string; ownerLabelHint?: string } = {};

  if (input?.deviceNameHint !== undefined) {
    if (typeof input.deviceNameHint !== 'string') {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: 'Device name hint must be a string.',
      };
    }
    const trimmed = input.deviceNameHint.trim();
    if (trimmed.length > PAIRING_HINT_MAX_LENGTH) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: `Device name hint must be at most ${PAIRING_HINT_MAX_LENGTH} characters.`,
      };
    }
    if (trimmed.length > 0) {
      body.deviceNameHint = trimmed;
    }
  }

  if (input?.ownerLabelHint !== undefined) {
    if (typeof input.ownerLabelHint !== 'string') {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: 'Owner label hint must be a string.',
      };
    }
    const trimmed = input.ownerLabelHint.trim();
    if (trimmed.length > PAIRING_HINT_MAX_LENGTH) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message: `Owner label hint must be at most ${PAIRING_HINT_MAX_LENGTH} characters.`,
      };
    }
    if (trimmed.length > 0) {
      body.ownerLabelHint = trimmed;
    }
  }

  return { ok: true, body };
}

/**
 * Validates the exact shape of a POST /api/devices/pairing-codes 201 response
 * so malformed payloads are rejected as unexpected server responses.
 */
export function validatePairingCodeResponse(value: unknown): PairingCodeResponse | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;

  if (typeof obj.pairingId !== 'string' || obj.pairingId.trim().length === 0) {
    return null;
  }
  if (typeof obj.pairingCode !== 'string' || obj.pairingCode.trim().length === 0) {
    return null;
  }
  if (typeof obj.expiresAt !== 'string' || Number.isNaN(Date.parse(obj.expiresAt))) {
    return null;
  }
  if (
    typeof obj.ttlSeconds !== 'number' ||
    !Number.isFinite(obj.ttlSeconds) ||
    obj.ttlSeconds <= 0
  ) {
    return null;
  }

  return {
    pairingId: obj.pairingId.trim(),
    pairingCode: obj.pairingCode.trim(),
    expiresAt: obj.expiresAt,
    ttlSeconds: obj.ttlSeconds,
  };
}

export function classifyPairingError(code?: string): PairingErrorKind {
  switch (code) {
    case 'UNAUTHORIZED':
    case 'HTTP_401':
      return 'unauthorized';
    case 'CSRF_TOKEN_INVALID':
    case 'CSRF_ORIGIN_REJECTED':
      return 'csrf';
    case 'RATE_LIMITED':
    case 'HTTP_429':
      return 'rateLimited';
    case 'VALIDATION_ERROR':
    case 'INVALID_JSON':
    case 'INVALID_BODY':
    case 'PAYLOAD_TOO_LARGE':
    case 'HTTP_400':
    case 'HTTP_413':
    case 'HTTP_415':
    case 'HTTP_422':
      return 'validation';
    case 'NETWORK_ERROR':
      return 'network';
    case 'API_UNAVAILABLE':
    case 'ENDPOINT_UNAVAILABLE':
    case 'HTTP_405':
    case 'HTTP_501':
    case 'HTTP_502':
    case 'HTTP_503':
    case 'HTTP_504':
      return 'unavailable';
    default:
      return 'unexpected';
  }
}

export function getRemainingValiditySeconds(expiresAt: string, nowMs: number = Date.now()): number {
  const expiryMs = Date.parse(expiresAt);
  if (Number.isNaN(expiryMs)) return 0;
  return Math.max(0, Math.ceil((expiryMs - nowMs) / 1000));
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export interface PairingSubmissionGuardResult<T> {
  ignored: boolean;
  value?: T;
}

/**
 * Prevents duplicate concurrent pairing-code submissions and discards late
 * responses resolved after the dialog has been closed or unmounted.
 */
export function createPairingSubmissionGuard() {
  let inFlight = false;
  let generation = 0;

  return {
    isInFlight(): boolean {
      return inFlight;
    },
    reset(): void {
      generation += 1;
      inFlight = false;
    },
    async run<T>(task: () => Promise<T>): Promise<PairingSubmissionGuardResult<T>> {
      if (inFlight) {
        return { ignored: true };
      }
      const runGeneration = generation;
      inFlight = true;
      try {
        const value = await task();
        if (generation !== runGeneration) {
          return { ignored: true };
        }
        return { ignored: false, value };
      } finally {
        if (generation === runGeneration) {
          inFlight = false;
        }
      }
    },
  };
}
