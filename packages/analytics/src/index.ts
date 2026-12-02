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

function normalizeKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,80}$/;

function currentPath(): string {
  if (typeof window !== 'undefined' && window.location) {
    return window.location.pathname || '/';
  }
  return '/';
}

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 4 || value == null) return false;
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item, depth + 1));
  if (typeof value !== 'object') return false;

  return Object.entries(value as Record<string, unknown>).some(
    ([key, nested]) => FORBIDDEN_KEY_PATTERN.test(normalizeKey(key)) || hasForbiddenKey(nested, depth + 1)
  );
}

function cleanPath(path: string | undefined): string {
  const candidate = (path || currentPath()).trim() || '/';
  try {
    return new URL(candidate, 'https://analytics.local').pathname.slice(0, 240) || '/';
  } catch {
    return candidate.split(/[?#]/, 1)[0].slice(0, 240) || '/';
  }
}

function clonePayload(payload: AnalyticsPayload | undefined): AnalyticsPayload | undefined {
  if (!payload) return undefined;
  return JSON.parse(JSON.stringify(payload)) as AnalyticsPayload;
}

function validatePayload(payload: AnalyticsPayload | undefined): boolean {
  if (!payload) return true;
  return !hasForbiddenKey(payload);
}

export function createHttpTransport(endpoint: string): AnalyticsTransport {
  return async (events) => {
    if (!endpoint || events.length === 0) return;
    const body = JSON.stringify({ events });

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
  const transport = config.transport || (config.endpoint ? createHttpTransport(config.endpoint) : undefined);
  const enabled = config.enabled !== false && Boolean(appId) && Boolean(transport);
  const batchSize = Math.max(1, Math.min(config.batchSize ?? 10, 50));
  const flushIntervalMs = Math.max(250, config.flushIntervalMs ?? 2000);
  const queue: AnalyticsEvent[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushChain: Promise<void> = Promise.resolve();
  let teardownsInProgress = 0;
  let lifecycleListenersRegistered = false;

  async function flush(): Promise<void> {
    if (!transport || !enabled) return;

    const run = flushChain.then(async () => {
      while (queue.length > 0) {
        const events = queue.splice(0, batchSize);
        try {
          await transport(events);
        } catch {
          queue.unshift(...events);
          if (queue.length > 100) queue.splice(0, queue.length - 100);
          break;
        }
      }
      if (teardownsInProgress === 0 && queue.length > 0) schedule();
    });

    flushChain = run;
    await run;
  }

  function schedule(): void {
    if (timer || !transport || !enabled) return;
    timer = setInterval(() => {
      void flush();
    }, flushIntervalMs);
    const maybeUnref = (timer as unknown as { unref?: () => void } | null)?.unref;
    if (typeof maybeUnref === 'function') {
      maybeUnref.call(timer);
    }
  }

  function registerLifecycleListeners(): void {
    if (lifecycleListenersRegistered || typeof window === 'undefined' || !transport || !enabled) return;
    window.addEventListener('pagehide', flushOnExit);
    document.addEventListener('visibilitychange', flushWhenHidden);
    lifecycleListenersRegistered = true;
  }

  function unregisterLifecycleListeners(): void {
    if (!lifecycleListenersRegistered || typeof window === 'undefined') return;
    window.removeEventListener('pagehide', flushOnExit);
    document.removeEventListener('visibilitychange', flushWhenHidden);
    lifecycleListenersRegistered = false;
  }

  function track(name: AnalyticsEventName, payload?: AnalyticsPayload, path?: string): boolean {
    if (!enabled || !EVENT_NAME_PATTERN.test(name) || !validatePayload(payload)) return false;

    registerLifecycleListeners();
    if (queue.length >= 100) queue.splice(0, queue.length - 99);
    queue.push({
      name,
      appId,
      path: cleanPath(path),
      occurredAt: new Date().toISOString(),
      payload: clonePayload(payload),
    });

    if (queue.length >= batchSize) {
      void flush();
    } else {
      schedule();
    }

    return true;
  }

  const flushOnExit = () => {
    void flush();
  };
  const flushWhenHidden = () => {
    if (document.visibilityState === 'hidden') flushOnExit();
  };

  return {
    appId,
    enabled,
    track,
    pageview(path?: string) {
      return track('pageview', undefined, path);
    },
    flush,
    async teardown() {
      teardownsInProgress += 1;
      unregisterLifecycleListeners();
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      try {
        await flush();
      } finally {
        teardownsInProgress -= 1;
      }
    },
  };
}
