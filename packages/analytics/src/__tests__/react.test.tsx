// @vitest-environment jsdom

import React, { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';
import { AnalyticsProvider, useAnalytics } from '../react';
import { createFakeIndexedDb } from './fake-indexeddb';

function TrackButton() {
  const analytics = useAnalytics();
  return <button type="button" onClick={() => analytics.track('enter_hub_cta_click')}>Track</button>;
}

function createCollector() {
  const batches: AnalyticsEvent[][] = [];
  return {
    batches,
    transport: vi.fn(async (events: AnalyticsEvent[]) => {
      batches.push(events);
    }),
  };
}

describe('AnalyticsProvider lifecycle', () => {
  const originalIndexedDb = globalThis.indexedDB;
  const originalKeyRange = globalThis.IDBKeyRange;

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = originalIndexedDb;
    (globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = originalKeyRange;
  });

  it('does not tear down a caller-supplied client when the provider unmounts', async () => {
    const collector = createCollector();
    const shared = createAnalyticsClient({
      appId: 'sunshade-www',
      transport: collector.transport,
      batchSize: 1,
    });

    const mounted = render(
      <AnalyticsProvider appId="sunshade-www" client={shared}>
        <TrackButton />
      </AnalyticsProvider>
    );
    mounted.unmount();

    expect(shared.track('enter_hub_cta_click')).toBe(true);
    await shared.teardown();
    expect(collector.batches).toHaveLength(1);
  });

  it('uses a live provider-owned client after Strict Mode effect replay', async () => {
    const collector = createCollector();

    render(
      <StrictMode>
        <AnalyticsProvider appId="sunshade-www" transport={collector.transport} batchSize={1}>
          <TrackButton />
        </AnalyticsProvider>
      </StrictMode>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Track' }));
    await waitFor(() => expect(collector.transport).toHaveBeenCalled());
    expect(collector.batches.flat().some((event) => event.name === 'enter_hub_cta_click')).toBe(true);
  });

  it('removes browser lifecycle listeners after Strict Mode unmount', async () => {
    const collector = createCollector();
    const windowAdd = vi.spyOn(window, 'addEventListener');
    const windowRemove = vi.spyOn(window, 'removeEventListener');
    const documentAdd = vi.spyOn(document, 'addEventListener');
    const documentRemove = vi.spyOn(document, 'removeEventListener');

    const mounted = render(
      <StrictMode>
        <AnalyticsProvider appId="sunshade-www" transport={collector.transport} batchSize={1}>
          <TrackButton />
        </AnalyticsProvider>
      </StrictMode>
    );

    await screen.findByRole('button', { name: 'Track' });
    expect(windowAdd.mock.calls.filter(([name]) => name === 'pagehide')).toHaveLength(0);
    expect(documentAdd.mock.calls.filter(([name]) => name === 'visibilitychange')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Track' }));
    await waitFor(() => expect(collector.transport).toHaveBeenCalled());
    mounted.unmount();

    const pagehideAdds = windowAdd.mock.calls.filter(([name]) => name === 'pagehide').length;
    const pagehideRemoves = windowRemove.mock.calls.filter(([name]) => name === 'pagehide').length;
    const visibilityAdds = documentAdd.mock.calls.filter(([name]) => name === 'visibilitychange').length;
    const visibilityRemoves = documentRemove.mock.calls.filter(([name]) => name === 'visibilitychange').length;

    expect(pagehideAdds).toBeGreaterThan(0);
    expect(visibilityAdds).toBeGreaterThan(0);
    expect(pagehideRemoves).toBe(pagehideAdds);
    expect(visibilityRemoves).toBe(visibilityAdds);
  });

  it('does not leak listeners from discarded Strict Mode renders when IndexedDB has a seeded backlog', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    (globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = {
      only: (val: string) => ({ onlyValue: val }),
    };
    const fake = createFakeIndexedDb([
      {
        id: 1,
        appId: 'sunshade-www',
        event: {
          name: 'pageview',
          appId: 'sunshade-www',
          path: '/seeded',
          occurredAt: '2026-12-07T12:00:00.000Z',
        },
      },
    ]);
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    const collector = createCollector();
    const windowAdd = vi.spyOn(window, 'addEventListener');
    const windowRemove = vi.spyOn(window, 'removeEventListener');
    const documentAdd = vi.spyOn(document, 'addEventListener');
    const documentRemove = vi.spyOn(document, 'removeEventListener');

    const mounted = render(
      <StrictMode>
        <AnalyticsProvider
          appId="sunshade-www"
          transport={collector.transport}
          offlineStoreName="test_strict_seeded_listeners"
          batchSize={1}
        >
          <div>Ready</div>
        </AnalyticsProvider>
      </StrictMode>
    );

    await screen.findByText('Ready');
    await waitFor(() =>
      expect(windowAdd.mock.calls.filter(([name]) => name === 'online').length).toBeGreaterThan(0)
    );

    mounted.unmount();

    const pagehideAdds = windowAdd.mock.calls.filter(([name]) => name === 'pagehide').length;
    const pagehideRemoves = windowRemove.mock.calls.filter(([name]) => name === 'pagehide').length;
    const onlineAdds = windowAdd.mock.calls.filter(([name]) => name === 'online').length;
    const onlineRemoves = windowRemove.mock.calls.filter(([name]) => name === 'online').length;
    const visibilityAdds = documentAdd.mock.calls.filter(([name]) => name === 'visibilitychange').length;
    const visibilityRemoves = documentRemove.mock.calls.filter(([name]) => name === 'visibilitychange').length;

    expect(pagehideAdds).toBe(1);
    expect(onlineAdds).toBe(1);
    expect(visibilityAdds).toBe(1);
    expect(pagehideRemoves).toBe(pagehideAdds);
    expect(onlineRemoves).toBe(onlineAdds);
    expect(visibilityRemoves).toBe(visibilityAdds);
  });

  it('keeps retries and reconnect listeners active in Strict Mode when cleanup send fails', async () => {
    let onlineState = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onlineState);
    (globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = {
      only: (val: string) => ({ onlyValue: val }),
    };
    const fake = createFakeIndexedDb([
      {
        id: 1,
        appId: 'sunshade-www',
        event: {
          name: 'pageview',
          appId: 'sunshade-www',
          path: '/strict-retry',
          occurredAt: '2026-12-07T12:00:00.000Z',
        },
      },
    ]);
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fake.factory;

    let failuresRemaining = 2;
    const delivered: AnalyticsEvent[] = [];
    const transport = vi.fn(async (events: AnalyticsEvent[]) => {
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error('transient network failure');
      }
      delivered.push(...events);
    });

    const mounted = render(
      <StrictMode>
        <AnalyticsProvider
          appId="sunshade-www"
          transport={transport}
          offlineStoreName="test_strict_cleanup_retry"
          flushIntervalMs={10_000}
        >
          <div>Live</div>
        </AnalyticsProvider>
      </StrictMode>
    );

    await screen.findByText('Live');
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(delivered).toHaveLength(0);

    // Simulate connectivity recovery without tracking any new event
    onlineState = true;
    window.dispatchEvent(new Event('online'));
    await waitFor(() => expect(delivered).toHaveLength(1));
    expect(delivered[0].path).toBe('/strict-retry');

    mounted.unmount();
  });
});
