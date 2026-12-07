// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';

interface FakeRecord {
  id: number;
  appId: string;
  event: AnalyticsEvent;
  leaseOwner?: string | null;
  leaseExpiresAt?: number;
}

interface FakeIndexedDbOptions {
  holdOnAdd?: boolean;
}

function createFakeIndexedDb(initialRecords: FakeRecord[] = [], options: FakeIndexedDbOptions = {}) {
  const stores = new Map<string, { records: FakeRecord[]; nextId: number }>();
  const heldCompletions: Array<() => void> = [];
  let holdOnAdd = Boolean(options.holdOnAdd);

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

  function createTransaction(bucket: { records: FakeRecord[]; nextId: number }, indexNames: Set<string>) {
    let pendingOps = 0;
    let held = false;

    const tx: Record<string, unknown> = {
      oncomplete: null,
      onerror: null,
      onabort: null,
      objectStore: () => storeApi,
    };

    function maybeComplete() {
      if (pendingOps === 0 && !held && typeof tx.oncomplete === 'function') {
        (tx.oncomplete as () => void)();
      }
    }

    function scheduleOp<T>(executor: () => T, isAdd = false) {
      pendingOps += 1;
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        try {
          req.result = executor();
          if (isAdd && holdOnAdd) {
            held = true;
            heldCompletions.push(() => {
              held = false;
              maybeComplete();
            });
          }
          if (typeof req.onsuccess === 'function') {
            (req.onsuccess as (ev: unknown) => void)({ target: req });
          }
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') {
            (req.onerror as (ev: unknown) => void)({ target: req });
          }
        } finally {
          pendingOps -= 1;
          maybeComplete();
        }
      });
      return req;
    }

    const storeApi = {
      indexNames: { contains: (n: string) => indexNames.has(n) },
      createIndex: (idx: string) => indexNames.add(idx),
      add: (value: Omit<FakeRecord, 'id'>) =>
        scheduleOp(() => {
          const id = bucket.nextId++;
          bucket.records.push({
            id,
            appId: value.appId,
            event: structuredClone(value.event),
            leaseOwner: value.leaseOwner ?? null,
            leaseExpiresAt: value.leaseExpiresAt ?? 0,
          });
          return id;
        }, true),
      put: (value: FakeRecord) =>
        scheduleOp(() => {
          const idx = bucket.records.findIndex((r) => r.id === value.id);
          const copy: FakeRecord = {
            ...value,
            event: structuredClone(value.event),
          };
          if (idx === -1) {
            bucket.records.push(copy);
          } else {
            bucket.records[idx] = copy;
          }
          return value.id;
        }),
      delete: (id: number) =>
        scheduleOp(() => {
          const idx = bucket.records.findIndex((r) => r.id === id);
          if (idx !== -1) bucket.records.splice(idx, 1);
          return undefined;
        }),
      index: () => ({
        getAll: (range?: { onlyValue?: string }) =>
          scheduleOp(() => {
            const list = range?.onlyValue
              ? bucket.records.filter((r) => r.appId === range.onlyValue)
              : bucket.records;
            return list.map((r) => ({ ...r, event: structuredClone(r.event) }));
          }),
      }),
    };

    return tx;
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
        transaction: () => createTransaction(bucket, indexNames),
      };

      const openReq: Record<string, unknown> = {
        result: db,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
        transaction: createTransaction(bucket, indexNames),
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

  return {
    factory,
    getBucket,
    setHoldOnAdd: (next: boolean) => {
      holdOnAdd = next;
    },
    flushHeldTransactions: () => {
      while (heldCompletions.length > 0) {
        heldCompletions.shift()?.();
      }
    },
    heldCount: () => heldCompletions.length,
  };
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

    await vi.waitFor(() => expect(fake.getBucket('test_offline_queue').records).toHaveLength(2));
    expect(transport).not.toHaveBeenCalled();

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

    const remaining = fake.getBucket('test_hydrate_queue').records;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].appId).toBe('other-app');
    await analytics.teardown();
  });

  it('delivers persisted records once across two clients sharing an IndexedDB store', async () => {
    const fake = createFakeIndexedDb();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    onlineState = false;
    const delivered: AnalyticsEvent[] = [];
    const transport = vi.fn(async (events: AnalyticsEvent[]) => {
      delivered.push(...events);
    });

    const tabA = createAnalyticsClient({
      appId: 'cozy',
      transport,
      offlineStoreName: 'test_cross_tab_queue',
    });

    expect(tabA.track('pageview', undefined, '/feed')).toBe(true);
    await vi.waitFor(() => expect(fake.getBucket('test_cross_tab_queue').records).toHaveLength(1));

    const tabB = createAnalyticsClient({
      appId: 'cozy',
      transport,
      offlineStoreName: 'test_cross_tab_queue',
    });

    // Reconnect and flush both tabs sequentially
    onlineState = true;
    await tabA.flush();
    await tabB.flush();

    expect(delivered).toHaveLength(1);
    expect(delivered[0].path).toBe('/feed');
    expect(fake.getBucket('test_cross_tab_queue').records).toHaveLength(0);

    await tabA.teardown();
    await tabB.teardown();
  });

  it('waits for IndexedDB transaction completion before resolving offline teardown', async () => {
    const fake = createFakeIndexedDb([], { holdOnAdd: true });
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    onlineState = false;
    const analytics = createAnalyticsClient({
      appId: 'cozy',
      transport: async () => {},
      offlineStoreName: 'test_tx_commit_queue',
    });

    expect(analytics.track('pageview', undefined, '/offline-page')).toBe(true);
    await vi.waitFor(() => expect(fake.heldCount()).toBe(1));

    let teardownSettled = false;
    const teardownPromise = analytics.teardown().then(() => {
      teardownSettled = true;
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(teardownSettled).toBe(false);

    fake.flushHeldTransactions();
    await teardownPromise;

    expect(teardownSettled).toBe(true);
    expect(fake.getBucket('test_tx_commit_queue').records).toHaveLength(1);
    expect(fake.getBucket('test_tx_commit_queue').records[0].event.path).toBe('/offline-page');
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
