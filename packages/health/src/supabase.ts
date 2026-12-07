import { SupabasePingOptions, SupabasePingResult } from './types';

const DEFAULT_PING_TIMEOUT_MS = 1500;

function readEnvValue(value?: string): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Performs a lightweight HEAD probe against Supabase PostgREST (/rest/v1/)
 * to verify database reachability and measure round-trip latency.
 */
export async function pingSupabase(options: SupabasePingOptions = {}): Promise<SupabasePingResult> {
  const env = options.env ?? (typeof process !== 'undefined' ? process.env : {});
  const rawUrl =
    readEnvValue(options.url) ??
    readEnvValue(env.SUPABASE_URL) ??
    readEnvValue(env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey =
    readEnvValue(options.anonKey) ??
    readEnvValue(env.SUPABASE_ANON_KEY) ??
    readEnvValue(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_PING_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  if (!rawUrl) {
    return {
      status: 'up',
      latencyMs: 0,
      configured: false,
    };
  }

  if (typeof fetchFn !== 'function') {
    return {
      status: 'down',
      latencyMs: 0,
      configured: true,
      error: 'Global fetch implementation unavailable',
    };
  }

  const normalizedUrl = rawUrl.replace(/\/+$/, '');
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers: Record<string, string> = {};
    if (anonKey) {
      headers.apikey = anonKey;
    }

    const res = await fetchFn(`${normalizedUrl}/rest/v1/`, {
      method: 'HEAD',
      headers,
      signal: controller.signal,
    });

    const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const latencyMs = Math.max(0, Math.round(endedAt - startedAt));
    const isUp = res.ok || res.status === 401;

    return {
      status: isUp ? 'up' : 'down',
      latencyMs,
      configured: true,
      statusCode: res.status,
      ...(isUp ? {} : { error: `Supabase HTTP ${res.status}` }),
    };
  } catch (err: unknown) {
    const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const latencyMs = Math.max(0, Math.round(endedAt - startedAt));
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: 'down',
      latencyMs,
      configured: true,
      error: isAbort
        ? `Supabase ping timeout (${timeoutMs}ms exceeded)`
        : err instanceof Error
        ? err.message
        : 'Supabase ping failed',
    };
  } finally {
    clearTimeout(timer);
  }
}
