/**
 * @digitalcanopy/analytics
 * Cookieless analytics primitives for SunShade public experiences.
 *
 * The client never reads or writes cookies, localStorage, sessionStorage,
 * user identifiers, IP addresses, or browser fingerprints. Events are batched
 * in memory and sent to a caller-provided JSON endpoint.
 */

export type AnalyticsEventName =
  | 'pageview'
  | 'enter_hub_cta_click'
  | 'leaderboard_filter_change'
  | 'app_directory_launch'
  | 'public_profile_view'
  | (string & {});

export type AnalyticsPayloadValue = string | number | boolean | null;
export type AnalyticsPayload = Record<string, AnalyticsPayloadValue | AnalyticsPayloadValue[]>;

export interface AnalyticsEvent {
  name: AnalyticsEventName;
  appId: string;
  path: string;
  occurredAt: string;
  payload?: AnalyticsPayload;
}

export type AnalyticsTransport = (events: AnalyticsEvent[]) => Promise<void>;

export interface AnalyticsClientConfig {
  appId: string;
  endpoint?: string;
  enabled?: boolean;
  transport?: AnalyticsTransport;
  batchSize?: number;
  flushIntervalMs?: number;
}

export interface AnalyticsClient {
  readonly appId: string;
  readonly enabled: boolean;
  track(name: AnalyticsEventName, payload?: AnalyticsPayload, path?: string): boolean;
  pageview(path?: string): boolean;
  flush(): Promise<void>;
  teardown(): Promise<void>;
}

const FORBIDDEN_KEY_PATTERN = /(^|_)(email|user_?id|session|token|wallet|ip|cookie|password|secret)(_|$)/i;
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,80}$/;

function currentPath(): string {
  if (typeof window !== 'undefined' && window.location) {
    return `${window.location.pathname}${window.location.search}` || '/';
  }
  return '/';
}

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 4 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item, depth + 1));
  if (typeof value !== 'object') return false;

  return Object.entries(value as Record<string, unknown>).some(
    ([key, nested]) => FORBIDDEN_KEY_PATTERN.test(key) || hasForbiddenKey(nested, depth + 1)
  );
}

function cleanPath(path: string | undefined): string {
  const candidate = (path || currentPath()).trim() || '/';
  return candidate.slice(0, 240);
}

function validatePayload(payload: AnalyticsPayload | undefined): boolean {
  if (!payload) return true;
  return !hasForbiddenKey(payload);
}

export function createHttpTransport(endpoint: string): AnalyticsTransport {
  return async (events) => {
    if (!endpoint || events.length === 0) return;
    const body = JSON.stringify({ events });

    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const sent = navigator.sendBeacon(endpoint, new Blob([body], { type: 'application/json' }));
      if (sent) return;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'omit',
      cache: 'no-store',
    });

    if (!response.ok) {
      throw new Error(`Analytics transport failed with HTTP ${response.status}`);
    }
  };
}

export function createAnalyticsClient(config: AnalyticsClientConfig): AnalyticsClient {
  const appId = config.appId.trim();
  const enabled = config.enabled !== false && Boolean(appId);
  const batchSize = Math.max(1, Math.min(config.batchSize ?? 10, 50));
  const flushIntervalMs = Math.max(250, config.flushIntervalMs ?? 2000);
  const transport = config.transport || (config.endpoint ? createHttpTransport(config.endpoint) : undefined);
  const queue: AnalyticsEvent[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushing = false;

  async function flush(): Promise<void> {
    if (flushing || queue.length === 0 || !transport || !enabled) return;
    flushing = true;
    const events = queue.splice(0, queue.length);
    try {
      await transport(events);
    } catch {
      queue.unshift(...events.slice(0, 100));
    } finally {
      flushing = false;
    }
  }

  function schedule(): void {
    if (timer || !transport || !enabled) return;
    timer = setInterval(() => {
      void flush();
    }, flushIntervalMs);
    if (typeof timer === 'object' && timer && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  function track(name: AnalyticsEventName, payload?: AnalyticsPayload, path?: string): boolean {
    if (!enabled || !EVENT_NAME_PATTERN.test(name) || !validatePayload(payload)) return false;

    queue.push({
      name,
      appId,
      path: cleanPath(path),
      occurredAt: new Date().toISOString(),
      payload,
    });

    if (queue.length >= batchSize) {
      void flush();
    } else {
      schedule();
    }

    return true;
  }

  return {
    appId,
    enabled,
    track,
    pageview(path?: string) {
      return track('pageview', undefined, path);
    },
    flush,
    async teardown() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      await flush();
    },
  };
}
