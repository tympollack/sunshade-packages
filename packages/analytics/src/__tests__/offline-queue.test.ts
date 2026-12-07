// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';

interface FakeRecord {
  id: number;
  appId: string;
  event: AnalyticsEvent;
}

function createFakeIndexedDb(initialRecords: FakeRecord[] = []) {
  const stores = new Map<string, { records: FakeRecord[]; nextId: number }>();

  function getBucket(name: string) {
    let bucket = stores.get(name);
    if (!bucket) {
      const cloned = initialRecords.map((r) => ({ ...r, event: structuredClone(r.event) }));
      const maxId = cloned.reduce((acc, r) => Math.max(acc, r.id), 0);
      bucket = { records: cloned, nextId: maxId + 1 };
      stores.set(name, bucket);
    }
    return bucket;
  }

  function makeRequest<T>(executor: () => T, onDone?: () => void) {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
      transaction: null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as (ev: unknown) => void)({ target: req });
        }
        onDone?.();
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') {
          (req.onerror as (ev: unknown) => void)({ target: req });
        }
        onDone?.();
      }
    });
    return req;
  }

  const factory = {
    open(name: string) {
      const bucket = getBucket(name);
      const indexNames = new Set(['by_appId']);
      const objectStoreNames = new Set(['events']);

      const db = {
        objectStoreNames: { contains: (n: string) => objectStoreNames.has(n) },
        createObjectStore: () => ({
          indexNames: { contains: (n: string) => indexNames.has(n) },
          createIndex: (idx: string) => indexNames.add(idx),
        }),
        close: () => {},
        onclose: null as (() => void) | null,
        onversionchange: null as (() => void) | null,
        transaction: () => {
          let pendingOps = 0;
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              indexNames: { contains: (n: string) => indexNames.has(n) },
              createIndex: (idx: string) => indexNames.add(idx),
              add: (value: { appId: string; event: AnalyticsEvent }) => {
                pendingOps += 1;
                return makeRequest(
                  () => {
                    const id = bucket.nextId++;
                    bucket.records.push({ id, appId: value.appId, event: structuredClone(value.event) });
                    return id;
                  },
                  () => {
                    pendingOps -= 1;
                    if (pendingOps === 0 && typeof tx.oncomplete === 'function') {
                      (tx.oncomplete as () => void)();
                    }
                  }
                );
              },
              delete: (id: number) => {
                pendingOps += 1;
                return makeRequest(
                  () => {
                    const idx = bucket.records.findIndex((r) => r.id === id);
                    if (idx !== -1) bucket.records.splice(idx, 1);
                    return undefined;
                  },
                  () => {
                    pendingOps -= 1;
                    if (pendingOps === 0 && typeof tx.oncomplete === 'function') {
                      (tx.oncomplete as () => void)();
                    }
                  }
                );
              },
              index: () => ({
                getAll: (range?: { onlyValue?: string }) =>
                  makeRequest(() => {
                    if (range?.onlyValue) {
                      return bucket.records.filter((r) => r.appId === range.onlyValue);
                    }
                    return [...bucket.records];
                  }),
              }),
            }),
          };
          return tx;
        },
      };

      const openReq: Record<string, unknown> = {
        result: db,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
        transaction: db.transaction(),
      };

      queueMicrotask(() => {
        if (typeof openReq.onupgradeneeded === 'function') {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === 'function') {
          (openReq.onsuccess as () => void)();
        }
      });

      return openReq;
    },
  };

  return { factory, getBucket };
}

describe('@digitalcanopy/analytics IndexedDB offline queue', () => {
  const originalIndexedDb = globalThis.indexedDB;
  const originalKeyRange = globalThis.IDBKeyRange;
  let onlineState = true;

  beforeEach(() => {
    onlineState = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onlineState);
    (globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = {
      only: (val: string) => ({ onlyValue: val }),
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = originalIndexedDb;
    (globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = originalKeyRange;
  });

  it('persists events in IndexedDB while offline and auto-flushes when back online', async () => {
    const fake = createFakeIndexedDb();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    onlineState = false;
    const batches: AnalyticsEvent[][] = [];
    const transport = vi.fn(async (events: AnalyticsEvent[]) => {
      batches.push(events);
    });

    const analytics = createAnalyticsClient({
      appId: 'cozy',
      transport,
      batchSize: 1,
      offlineStoreName: 'test_offline_queue',
    });

    expect(analytics.track('pageview', undefined, '/feed')).toBe(true);
    expect(analytics.track('app_directory_launch', { target: 'hub' }, '/groups')).toBe(true);

    // Wait for async IndexedDB writes to settle while offline
    await new Promise((r) => setTimeout(r, 30));
    expect(transport).not.toHaveBeenCalled();
    expect(fake.getBucket('test_offline_queue').records).toHaveLength(2);

    // Simulate network recovery
    onlineState = true;
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(batches.flat()).toHaveLength(2));

    expect(batches.flat().map((e) => e.path)).toEqual(['/feed', '/groups']);
    expect(fake.getBucket('test_offline_queue').records).toHaveLength(0);
    await analytics.teardown();
  });

  it('hydrates previously persisted offline events on startup and removes them after delivery', async () => {
    const fake = createFakeIndexedDb([
      {
        id: 1,
        appId: 'patchwork',
        event: {
          name: 'pageview',
          appId: 'patchwork',
          path: '/audit',
          occurredAt: '2026-12-07T12:00:00.000Z',
        },
      },
      {
        id: 2,
        appId: 'other-app',
        event: {
          name: 'pageview',
          appId: 'other-app',
          path: '/ignored',
          occurredAt: '2026-12-07T12:00:00.000Z',
        },
      },
    ]);
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    const batches: AnalyticsEvent[][] = [];
    const analytics = createAnalyticsClient({
      appId: 'patchwork',
      transport: async (events) => {
        batches.push(events);
      },
      offlineStoreName: 'test_hydrate_queue',
    });

    await vi.waitFor(() => expect(batches.flat()).toHaveLength(1));
    expect(batches[0][0].path).toBe('/audit');

    // Only patchwork's record should be deleted; other-app remains untouched
    const remaining = fake.getBucket('test_hydrate_queue').records;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].appId).toBe('other-app');
    await analytics.teardown();
  });

  it('retains events in IndexedDB when transport fails and bounds maxQueueSize', async () => {
    const fake = createFakeIndexedDb();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    let shouldFail = true;
    const delivered: AnalyticsEvent[] = [];
    const analytics = createAnalyticsClient({
      appId: 'sunshade-hub',
      transport: async (events) => {
        if (shouldFail) throw new Error('offline');
        delivered.push(...events);
      },
      batchSize: 5,
      maxQueueSize: 2,
      offlineStoreName: 'test_bounded_queue',
    });

    analytics.track('pageview', undefined, '/one');
    analytics.track('pageview', undefined, '/two');
    analytics.track('pageview', undefined, '/three');
    await analytics.flush();

    expect(delivered).toHaveLength(0);
    await vi.waitFor(() => expect(fake.getBucket('test_bounded_queue').records).toHaveLength(2));
    expect(fake.getBucket('test_bounded_queue').records.map((r) => r.event.path)).toEqual(['/two', '/three']);

    shouldFail = false;
    await analytics.flush();
    expect(delivered.map((e) => e.path)).toEqual(['/two', '/three']);
    expect(fake.getBucket('test_bounded_queue').records).toHaveLength(0);
    await analytics.teardown();
  });

  it('falls back cleanly to in-memory queue when indexedDB throws', async () => {
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
      open: () => {
        throw new Error('SecurityError');
      },
    };

    const delivered: AnalyticsEvent[] = [];
    const analytics = createAnalyticsClient({
      appId: 'sunshade-www',
      transport: async (events) => {
        delivered.push(...events);
      },
    });

    expect(analytics.track('pageview', undefined, '/safe')).toBe(true);
    await analytics.teardown();
    expect(delivered.map((e) => e.path)).toEqual(['/safe']);
  });
});
