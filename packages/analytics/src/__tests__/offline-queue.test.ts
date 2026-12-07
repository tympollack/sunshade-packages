// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';
import { createFakeIndexedDb } from './fake-indexeddb';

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
