/**
 * @digitalcanopy/analytics
 * Cookieless analytics primitives for SunShade public experiences.
 *
 * The client never reads or writes cookies, localStorage, sessionStorage,
 * user identifiers, IP addresses, or browser fingerprints. Events are batched
 * in memory (with optional IndexedDB offline buffering) and sent to a
 * caller-provided JSON endpoint.
 */

import { createIndexedDbOfflineQueue, type OfflineQueueStore } from './offline-queue';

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
  offlineQueue?: boolean;
  offlineStoreName?: string;
  maxQueueSize?: number;
}

export interface AnalyticsClient {
  readonly appId: string;
  readonly enabled: boolean;
  track(name: AnalyticsEventName, payload?: AnalyticsPayload, path?: string): boolean;
  pageview(path?: string): boolean;
  flush(): Promise<void>;
  teardown(): Promise<void>;
}

interface QueuedAnalyticsItem {
  event: AnalyticsEvent;
  idbKey: number | null;
  idbPromise?: Promise<number | null>;
}

const FORBIDDEN_KEY_PATTERN = /(^|_)(email|user_?id|session|token|wallet|ip|cookie|password|secret)(_|$)/i;
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,80}$/;

function normalizeKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function currentPath(): string {
  if (typeof window !== 'undefined' && window.location) {
    return window.location.pathname || '/';
  }
  return '/';
}

function isBrowserOnline(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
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
  const maxQueueSize = Math.max(1, Math.min(config.maxQueueSize ?? 100, 500));
  const useOfflineQueue = config.offlineQueue !== false && enabled;
  const offlineStore: OfflineQueueStore | null = useOfflineQueue
    ? createIndexedDbOfflineQueue(appId, config.offlineStoreName)
    : null;

  const queue: QueuedAnalyticsItem[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushChain: Promise<void> = Promise.resolve();
  let teardownsInProgress = 0;
  let lifecycleListenersRegistered = false;

  async function resolveKeys(items: QueuedAnalyticsItem[]): Promise<number[]> {
    const keys: number[] = [];
    for (const item of items) {
      if (item.idbKey !== null) {
        keys.push(item.idbKey);
      } else if (item.idbPromise) {
        const key = await item.idbPromise;
        if (key !== null) {
          item.idbKey = key;
          keys.push(key);
        }
      }
    }
    return keys;
  }

  function evictOverflow(): void {
    if (queue.length <= maxQueueSize) return;
    const evicted = queue.splice(0, queue.length - maxQueueSize);
    if (offlineStore?.persistent) {
      void resolveKeys(evicted).then((keys) => offlineStore.remove(keys));
    }
  }

  const flushOnExit = () => {
    void flush();
  };
  const flushWhenHidden = () => {
    if (document.visibilityState === 'hidden') flushOnExit();
  };
  const flushOnOnline = () => {
    void flush();
  };

  function registerLifecycleListeners(): void {
    if (lifecycleListenersRegistered || !transport || !enabled) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('pagehide', flushOnExit);
    window.addEventListener('online', flushOnOnline);
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', flushWhenHidden);
    }
    lifecycleListenersRegistered = true;
  }

  function unregisterLifecycleListeners(): void {
    if (!lifecycleListenersRegistered || typeof window === 'undefined') return;
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', flushOnExit);
      window.removeEventListener('online', flushOnOnline);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', flushWhenHidden);
    }
    lifecycleListenersRegistered = false;
  }

  const hydratePromise: Promise<void> = offlineStore?.persistent
    ? offlineStore.loadAll().then((stored) => {
        if (stored.length === 0) return;
        const hydrated: QueuedAnalyticsItem[] = stored.map((row) => ({
          event: row.event,
          idbKey: row.id,
        }));
        queue.unshift(...hydrated);
        evictOverflow();
        if (teardownsInProgress === 0 && queue.length > 0) {
          registerLifecycleListeners();
          if (isBrowserOnline()) {
            void flush();
          }
        }
      })
    : Promise.resolve();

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

  async function flush(): Promise<void> {
    if (!transport || !enabled) return;

    const run = flushChain.then(async () => {
      await hydratePromise;

      if (!isBrowserOnline()) {
        if (teardownsInProgress === 0 && queue.length > 0) {
          registerLifecycleListeners();
        }
        return;
      }

      while (queue.length > 0) {
        const batch = queue.splice(0, batchSize);
        const batchKeys = offlineStore?.persistent ? await resolveKeys(batch) : [];
        try {
          await transport(batch.map((item) => item.event));
          if (offlineStore?.persistent && batchKeys.length > 0) {
            await offlineStore.remove(batchKeys);
          }
        } catch {
          queue.unshift(...batch);
          evictOverflow();
          break;
        }
      }

      if (teardownsInProgress === 0 && queue.length > 0) schedule();
    });

    flushChain = run;
    await run;
  }

  function track(name: AnalyticsEventName, payload?: AnalyticsPayload, path?: string): boolean {
    if (!enabled || !EVENT_NAME_PATTERN.test(name) || !validatePayload(payload)) return false;

    const event: AnalyticsEvent = {
      name,
      appId,
      path: cleanPath(path),
      occurredAt: new Date().toISOString(),
      payload: clonePayload(payload),
    };

    const item: QueuedAnalyticsItem = { event, idbKey: null };
    if (offlineStore?.persistent) {
      item.idbPromise = offlineStore.enqueue(event).then((key) => {
        item.idbKey = key;
        return key;
      });
    }

    registerLifecycleListeners();
    queue.push(item);
    evictOverflow();

    if (queue.length >= batchSize && isBrowserOnline()) {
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
