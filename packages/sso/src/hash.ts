const textEncoder = new TextEncoder();
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw new Error('[digitalcanopy/sso] Web Crypto API (crypto.subtle) is unavailable.');
  }
  return c;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Normalizes a printed bootstrap access code by trimming whitespace and
 * uppercasing characters. Do NOT apply to mixed-case high-entropy invite tokens.
 */
export function normalizeAccessCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Constant-time string comparison backed by Web Crypto HMAC-SHA-256 so neither
 * character positions nor input lengths leak through timing side-channels.
 */
export async function constantTimeEqual(
  left: string,
  right: string
): Promise<boolean> {
  const c = getWebCrypto();
  const key = await c.subtle.generateKey(
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  const leftDigest = await c.subtle.sign(
    'HMAC',
    key,
    textEncoder.encode(left)
  );
  return c.subtle.verify('HMAC', key, leftDigest, textEncoder.encode(right));
}

/**
 * Computes the lowercase SHA-256 hex digest of an access code or token using
 * the Web Crypto API (`crypto.subtle`). Zero Node-only dependencies.
 */
export async function hashAccessCode(code: string): Promise<string> {
  const c = getWebCrypto();
  const digest = await c.subtle.digest('SHA-256', textEncoder.encode(code));
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Hashes `input` with SHA-256 and verifies it against `storedHash` using
 * constant-time comparison. Returns `false` for malformed or empty hashes.
 */
export async function verifyAccessCode(
  input: string,
  storedHash: string
): Promise<boolean> {
  if (typeof input !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const normalizedStored = storedHash.trim().toLowerCase();
  if (!SHA256_HEX_REGEX.test(normalizedStored)) {
    return false;
  }
  const computedHash = await hashAccessCode(input);
  return constantTimeEqual(computedHash, normalizedStored);
}

/**
 * Generates a URL-safe base64url high-entropy token using Web Crypto CSPRNG.
 */
export function generateHighEntropyToken(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 128) {
    throw new RangeError('byteLength must be an integer between 16 and 128.');
  }
  const bytes = new Uint8Array(byteLength);
  getWebCrypto().getRandomValues(bytes);
  return base64UrlEncode(bytes);
}
