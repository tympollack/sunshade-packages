import { hashAccessCode, verifyAccessCode } from './hash';

export interface OtpChallenge {
  email: string;
  otpCode: string;
  otpHash: string;
  expiresAt: string;
}

export interface CreateOtpChallengeOptions {
  length?: number;
  now?: number;
}

export interface VerifyOtpChallengeInput {
  email: string;
  otpCode: string;
  storedHash: string;
  expiresAt: string | Date;
  consumedAt?: string | Date | null;
  now?: number;
}

export type VerifyOtpChallengeResult =
  | { valid: true }
  | { valid: false; reason: 'invalid' | 'expired' | 'consumed' };

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('[digitalcanopy/sso] Web Crypto API (crypto.getRandomValues) is unavailable.');
  }
  return c;
}

/**
 * Generates a cryptographically random numeric OTP using rejection sampling
 * (`byte < 250`) to eliminate modulo bias across digits 0–9.
 */
export function generateNumericOtp(length = 6): string {
  if (!Number.isInteger(length) || length < 4 || length > 12) {
    throw new RangeError('OTP length must be an integer between 4 and 12.');
  }

  const c = getWebCrypto();
  const digits: string[] = [];
  const pool = new Uint8Array(length * 2);

  while (digits.length < length) {
    c.getRandomValues(pool);
    for (let i = 0; i < pool.length && digits.length < length; i++) {
      const value = pool[i];
      if (value < 250) {
        digits.push(String(value % 10));
      }
    }
  }

  return digits.join('');
}

/**
 * Creates a single-use OTP challenge bound to the normalized email address.
 * Never store or log `otpCode`; persist only `otpHash` and `expiresAt`.
 */
export async function createOtpChallenge(
  email: string,
  ttlSeconds = 600,
  options: CreateOtpChallengeOptions = {}
): Promise<OtpChallenge> {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !normalizedEmail.includes('@')) {
    throw new TypeError('A valid email address is required to create an OTP challenge.');
  }
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new RangeError('ttlSeconds must be a positive finite number.');
  }

  const nowMs = options.now ?? Date.now();
  const otpCode = generateNumericOtp(options.length ?? 6);
  const otpHash = await hashAccessCode(`${normalizedEmail}:${otpCode}`);
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

  return {
    email: normalizedEmail,
    otpCode,
    otpHash,
    expiresAt,
  };
}

/**
 * Verifies an OTP submission against a persisted challenge hash, checking
 * consumption state and expiry before constant-time hash comparison.
 */
export async function verifyOtpChallenge(
  input: VerifyOtpChallengeInput
): Promise<VerifyOtpChallengeResult> {
  if (input.consumedAt) {
    return { valid: false, reason: 'consumed' };
  }

  const expiresMs =
    input.expiresAt instanceof Date
      ? input.expiresAt.getTime()
      : Date.parse(input.expiresAt);
  const nowMs = input.now ?? Date.now();

  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return { valid: false, reason: 'expired' };
  }

  const normalizedEmail = normalizeEmail(input.email);
  const normalizedCode = input.otpCode.trim();
  if (!normalizedEmail || !/^\d{4,12}$/.test(normalizedCode)) {
    return { valid: false, reason: 'invalid' };
  }

  const matched = await verifyAccessCode(
    `${normalizedEmail}:${normalizedCode}`,
    input.storedHash
  );
  return matched ? { valid: true } : { valid: false, reason: 'invalid' };
}
