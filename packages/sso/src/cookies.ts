export const PYM_SSO_DOMAIN = '.pymenergy.com';
export const SUNSHADE_SSO_DOMAIN = '.sunshade.icu';

export interface SessionCookieOptions {
  httpOnly: true;
  secure: true;
  sameSite: 'lax';
  path: string;
  domain: string;
  maxAge: number;
}

const COOKIE_DOMAIN_REGEX = /^\.?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

function normalizeCookieDomain(domain: string): string {
  const normalized = domain.trim().toLowerCase();
  if (!normalized || !COOKIE_DOMAIN_REGEX.test(normalized)) {
    throw new TypeError(
      `Invalid cookie domain "${domain}". Expected a fully qualified domain such as ".pymenergy.com" or ".sunshade.icu".`
    );
  }
  return normalized;
}

/**
 * Builds strict, ecosystem-isolated session cookie options guaranteeing
 * `httpOnly: true`, `secure: true`, `sameSite: 'lax'`, and explicit `domain`
 * scoping so sessions never leak across domains (e.g. `.pymenergy.com` vs
 * `.sunshade.icu`).
 */
export function buildSessionCookieOptions(
  domain: string,
  maxAgeSeconds: number,
  path = '/'
): SessionCookieOptions {
  const normalizedDomain = normalizeCookieDomain(domain);
  if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds < 0) {
    throw new RangeError('maxAgeSeconds must be a non-negative finite number.');
  }
  const normalizedPath = path.trim() || '/';
  if (!normalizedPath.startsWith('/') || /[\s;\r\n]/.test(normalizedPath)) {
    throw new TypeError(`Invalid cookie path "${path}".`);
  }

  return {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: normalizedPath,
    domain: normalizedDomain,
    maxAge: Math.floor(maxAgeSeconds),
  };
}

/**
 * Serializes a session cookie into an RFC 6265 `Set-Cookie` header value.
 */
export function serializeSessionCookie(
  name: string,
  value: string,
  options: SessionCookieOptions
): string {
  const parts = [
    `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${Math.floor(options.maxAge)}`,
    `Domain=${options.domain}`,
    'SameSite=Lax',
    'Secure',
    'HttpOnly',
  ];
  return parts.join('; ');
}

/**
 * Checks whether a request hostname belongs strictly inside an isolated cookie
 * domain boundary (e.g., `portal.pymenergy.com` matches `.pymenergy.com` but
 * never matches `.sunshade.icu` or `evilpymenergy.com`).
 */
export function isAllowedCookieDomain(
  hostname: string,
  cookieDomain: string
): boolean {
  const normalizedHost = hostname.trim().toLowerCase().split(':')[0];
  const bareDomain = normalizeCookieDomain(cookieDomain).replace(/^\./, '');
  return normalizedHost === bareDomain || normalizedHost.endsWith(`.${bareDomain}`);
}
