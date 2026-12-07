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
  autoHydrate?: boolean;
}

export interface AnalyticsClient {
  readonly appId: string;
  readonly enabled: boolean;
  start(): void;
  track(name: AnalyticsEventName, payload?: AnalyticsPayload, path?: string): boolean;
  pageview(path?: string): boolean;
  flush(): Promise<void>;
  teardown(): Promise<void>;
}

const FORBIDDEN_KEY_PATTERN = /(^|_)(email|user_?id|session|token|wallet|ip|cookie|password|secret)(_|$)/i;
const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{1,80}$/;
const CLAIM_LEASE_MS = 30_000;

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

  const memoryQueue: AnalyticsEvent[] = [];
  const pendingWrites = new Set<Promise<void>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let flushChain: Promise<void> = Promise.resolve();
  let teardownsInProgress = 0;
  let lifecycleListenersRegistered = false;
  let started = false;
  let cancelled = false;

  function pushMemory(event: AnalyticsEvent): void {
    if (memoryQueue.length >= maxQueueSize) {
      memoryQueue.splice(0, memoryQueue.length - maxQueueSize + 1);
    }
    memoryQueue.push(event);
  }

  async function waitForPendingWrites(): Promise<void> {
    while (pendingWrites.size > 0) {
      await Promise.all([...pendingWrites]);
    }
  }

  async function hasRemainingBacklog(): Promise<boolean> {
    if (memoryQueue.length > 0) return true;
    if (offlineStore?.persistent) {
      return offlineStore.hasPending();
    }
    return false;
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

  function start(): void {
    if (started || !enabled) return;
    started = true;
    cancelled = false;
    if (!offlineStore?.persistent) return;

    void offlineStore.hasPending().then((hasBacklog) => {
      if (!hasBacklog || cancelled || teardownsInProgress > 0) return;
      registerLifecycleListeners();
      if (isBrowserOnline()) {
        void flush();
      }
    });
  }

  async function flush(): Promise<void> {
    if (!transport || !enabled) return;

    const run = flushChain.then(async () => {
      await waitForPendingWrites();

      if (!isBrowserOnline()) {
        if (teardownsInProgress === 0 && (await hasRemainingBacklog())) {
          registerLifecycleListeners();
        }
        return;
      }

      while (memoryQueue.length > 0) {
        const events = memoryQueue.splice(0, batchSize);
        try {
          await transport(events);
        } catch {
          memoryQueue.unshift(...events);
          if (memoryQueue.length > maxQueueSize) {
            memoryQueue.splice(0, memoryQueue.length - maxQueueSize);
          }
          if (teardownsInProgress === 0 && memoryQueue.length > 0) schedule();
          return;
        }
      }

      if (offlineStore?.persistent) {
        while (true) {
          const claimed = await offlineStore.claimBatch(batchSize, CLAIM_LEASE_MS);
          if (claimed.length === 0) break;

          const ids = claimed.map((row) => row.id);
          try {
            await transport(claimed.map((row) => row.event));
            await offlineStore.remove(ids);
          } catch {
            await offlineStore.release(ids);
            if (teardownsInProgress === 0) schedule();
            return;
          }
        }
      }

      if (teardownsInProgress === 0 && (await hasRemainingBacklog())) {
        schedule();
      }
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

    cancelled = false;
    registerLifecycleListeners();

    if (offlineStore?.persistent) {
      let writePromise: Promise<void>;
      writePromise = offlineStore
        .enqueue(event, maxQueueSize)
        .then((result) => {
          if (!result.persisted) {
            pushMemory(event);
          }
        })
        .finally(() => {
          pendingWrites.delete(writePromise);
        });
      pendingWrites.add(writePromise);

      if (isBrowserOnline()) {
        if (pendingWrites.size >= batchSize) {
          void flush();
        } else {
          schedule();
        }
      }
    } else {
      pushMemory(event);
      if (memoryQueue.length >= batchSize && isBrowserOnline()) {
        void flush();
      } else {
        schedule();
      }
    }

    return true;
  }

  if (config.autoHydrate !== false && enabled) {
    start();
  }

  return {
    appId,
    enabled,
    start,
    track,
    pageview(path?: string) {
      return track('pageview', undefined, path);
    },
    flush,
    async teardown() {
      teardownsInProgress += 1;
      cancelled = true;
      started = false;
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
