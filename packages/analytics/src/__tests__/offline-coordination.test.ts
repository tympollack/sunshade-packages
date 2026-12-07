// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';
import { createFakeIndexedDb } from './fake-indexeddb';

describe('@digitalcanopy/analytics offline coordination & lease recovery', () => {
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

    onlineState = true;
    await tabA.flush();
    await tabB.flush();

    expect(delivered).toHaveLength(1);
    expect(delivered[0].path).toBe('/feed');
    expect(fake.getBucket('test_cross_tab_queue').records).toHaveLength(0);

    await tabA.teardown();
    await tabB.teardown();
  });

  it('does not evict newly tracked waiting events while an in-flight batch fills maxQueueSize', async () => {
    const fake = createFakeIndexedDb();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    let releaseFirstSend!: () => void;
    let markFirstSendStarted!: () => void;
    const firstSendGate = new Promise<void>((resolve) => {
      releaseFirstSend = resolve;
    });
    const firstSendStarted = new Promise<void>((resolve) => {
      markFirstSendStarted = resolve;
    });

    const delivered: AnalyticsEvent[] = [];
    let callCount = 0;
    const analytics = createAnalyticsClient({
      appId: 'cozy',
      batchSize: 1,
      maxQueueSize: 1,
      offlineStoreName: 'test_inflight_capacity_queue',
      transport: async (events) => {
        callCount += 1;
        if (callCount === 1) {
          markFirstSendStarted();
          await firstSendGate;
        }
        delivered.push(...events);
      },
    });

    expect(analytics.track('pageview', undefined, '/first')).toBe(true);
    await firstSendStarted;

    // While /first is in-flight, /second must fit in waiting capacity (maxQueueSize=1)
    expect(analytics.track('pageview', undefined, '/second')).toBe(true);
    await vi.waitFor(() =>
      expect(fake.getBucket('test_inflight_capacity_queue').records.some((r) => r.event.path === '/second')).toBe(true)
    );

    releaseFirstSend();
    await analytics.teardown();

    expect(delivered.map((e) => e.path)).toEqual(['/first', '/second']);
    expect(fake.getBucket('test_inflight_capacity_queue').records).toHaveLength(0);
  });

  it('schedules lease expiry wakeup and delivers abandoned leased records without new tracking', async () => {
    const fake = createFakeIndexedDb([
      {
        id: 1,
        appId: 'cozy',
        leaseOwner: 'closed-tab-claim',
        leaseExpiresAt: Date.now() + 60,
        event: {
          name: 'pageview',
          appId: 'cozy',
          path: '/abandoned',
          occurredAt: '2026-12-07T12:00:00.000Z',
        },
      },
    ]);
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    const delivered: AnalyticsEvent[] = [];
    const analytics = createAnalyticsClient({
      appId: 'cozy',
      flushIntervalMs: 10_000,
      offlineStoreName: 'test_abandoned_lease_queue',
      transport: async (events) => {
        delivered.push(...events);
      },
    });

    await vi.waitFor(() => expect(delivered).toHaveLength(1), { timeout: 2000 });
    expect(delivered[0].path).toBe('/abandoned');
    expect(fake.getBucket('test_abandoned_lease_queue').records).toHaveLength(0);
    await analytics.teardown();
  });

  it('renews active claim leases during slow sends so a second client does not duplicate', async () => {
    const fake = createFakeIndexedDb();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    onlineState = false;
    const delivered: Array<{ tab: string; path: string }> = [];
    let releaseSlowSend!: () => void;
    let markSlowSendStarted!: () => void;
    const slowSendGate = new Promise<void>((resolve) => {
      releaseSlowSend = resolve;
    });
    const slowSendStarted = new Promise<void>((resolve) => {
      markSlowSendStarted = resolve;
    });

    const tabA = createAnalyticsClient({
      appId: 'cozy',
      claimLeaseMs: 45,
      offlineStoreName: 'test_lease_renewal_queue',
      transport: async (events) => {
        markSlowSendStarted();
        await slowSendGate;
        for (const e of events) delivered.push({ tab: 'A', path: e.path });
      },
    });

    const tabB = createAnalyticsClient({
      appId: 'cozy',
      claimLeaseMs: 45,
      offlineStoreName: 'test_lease_renewal_queue',
      transport: async (events) => {
        for (const e of events) delivered.push({ tab: 'B', path: e.path });
      },
    });

    expect(tabA.track('pageview', undefined, '/slow')).toBe(true);
    await vi.waitFor(() => expect(fake.getBucket('test_lease_renewal_queue').records).toHaveLength(1));

    onlineState = true;
    const flushA = tabA.flush();
    await slowSendStarted;

    // Wait longer than the 45ms lease so renewal must keep the claim alive
    await new Promise((r) => setTimeout(r, 95));
    await tabB.flush();
    expect(delivered).toHaveLength(0);

    releaseSlowSend();
    await flushA;
    await tabB.flush();

    expect(delivered).toEqual([{ tab: 'A', path: '/slow' }]);
    expect(fake.getBucket('test_lease_renewal_queue').records).toHaveLength(0);

    await tabA.teardown();
    await tabB.teardown();
  });
});
