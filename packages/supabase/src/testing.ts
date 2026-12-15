import { getCookieByteLength } from './cookies';

export interface CookieLike {
  name: string;
  value: string;
  domain?: string;
  path?: string;
}

export interface SunshadeCookieBudgetOptions {
  maxTotalBytes?: number;
  maxCookieCount?: number;
  maxSingleCookieBytes?: number;
  domainFilter?: string | RegExp;
  namePattern?: RegExp;
}

export interface CookieBudgetEntry {
  name: string;
  bytes: number;
  domain?: string;
}

export interface CookieBudgetReport {
  totalBytes: number;
  totalCount: number;
  maxSingleCookieBytes: number;
  largestCookieName: string | null;
  cookies: CookieBudgetEntry[];
}

export const DEFAULT_COOKIE_BUDGET = {
  maxTotalBytes: 4096,
  maxCookieCount: 6,
  maxSingleCookieBytes: 3800,
} as const;

function parseRawCookieHeader(raw: string): CookieLike[] {
  if (!raw.trim()) return [];
  return raw
    .split(';')
    .map((segment) => segment.trim())
    .filter(Boolean)
    .map((segment) => {
      const eqIdx = segment.indexOf('=');
      if (eqIdx === -1) return { name: segment, value: '' };
      const name = segment.slice(0, eqIdx).trim();
      const rawValue = segment.slice(eqIdx + 1).trim();
      try {
        return { name, value: decodeURIComponent(rawValue) };
      } catch {
        return { name, value: rawValue };
      }
    });
}

function matchesDomain(domain: string | undefined, filter: string | RegExp): boolean {
  if (!domain) return false;
  if (typeof filter === 'string') {
    const normalizedFilter = filter.toLowerCase();
    const normalizedDomain = domain.toLowerCase();
    return normalizedDomain === normalizedFilter || normalizedDomain.endsWith(normalizedFilter);
  }
  return filter.test(domain);
}

/**
 * Measures serialized cookie count and byte lengths without logging token values.
 */
export function measureSunshadeCookieBudget(
  cookies: readonly CookieLike[] | string,
  options: Pick<SunshadeCookieBudgetOptions, 'domainFilter' | 'namePattern'> = {}
): CookieBudgetReport {
  const parsed = typeof cookies === 'string' ? parseRawCookieHeader(cookies) : cookies;
  const filtered = parsed.filter((cookie) => {
    if (options.domainFilter && !matchesDomain(cookie.domain, options.domainFilter)) {
      return false;
    }
    if (options.namePattern && !options.namePattern.test(cookie.name)) {
      return false;
    }
    return true;
  });

  const entries: CookieBudgetEntry[] = filtered.map((cookie) => ({
    name: cookie.name,
    bytes: getCookieByteLength(cookie.name, cookie.value),
    ...(cookie.domain ? { domain: cookie.domain } : {}),
  }));

  let totalBytes = 0;
  let maxSingleCookieBytes = 0;
  let largestCookieName: string | null = null;

  for (const entry of entries) {
    totalBytes += entry.bytes;
    if (entry.bytes > maxSingleCookieBytes) {
      maxSingleCookieBytes = entry.bytes;
      largestCookieName = entry.name;
    }
  }

  return {
    totalBytes,
    totalCount: entries.length,
    maxSingleCookieBytes,
    largestCookieName,
    cookies: entries,
  };
}

/**
 * Asserts that serialized cookies stay within SunShade's HTTP header / SSO budget
 * so `.sunshade.icu` apps never trigger HTTP 431 / 400 cookie lockouts.
 */
export function assertSunshadeCookieBudget(
  cookies: readonly CookieLike[] | string,
  options: SunshadeCookieBudgetOptions = {}
): CookieBudgetReport {
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_COOKIE_BUDGET.maxTotalBytes;
  const maxCookieCount = options.maxCookieCount ?? DEFAULT_COOKIE_BUDGET.maxCookieCount;
  const maxSingleCookieBytes =
    options.maxSingleCookieBytes ?? DEFAULT_COOKIE_BUDGET.maxSingleCookieBytes;

  const report = measureSunshadeCookieBudget(cookies, {
    domainFilter: options.domainFilter,
    namePattern: options.namePattern,
  });

  const violations: string[] = [];
  if (report.totalCount > maxCookieCount) {
    violations.push(`cookie count ${report.totalCount} exceeds max ${maxCookieCount}`);
  }
  if (report.totalBytes > maxTotalBytes) {
    violations.push(`total cookie bytes ${report.totalBytes} exceeds max ${maxTotalBytes}`);
  }
  if (report.maxSingleCookieBytes > maxSingleCookieBytes) {
    violations.push(
      `single cookie "${report.largestCookieName}" (${report.maxSingleCookieBytes} bytes) exceeds max ${maxSingleCookieBytes}`
    );
  }

  if (violations.length > 0) {
    const summary = report.cookies.map((c) => `${c.name}:${c.bytes}B`).join(', ');
    throw new Error(
      `[SunshadeCookieBudget] Cookie budget exceeded (${violations.join('; ')}). Breakdown: [${summary}]`
    );
  }

  return report;
}
