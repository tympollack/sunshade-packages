// @vitest-environment jsdom

import React, { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';
import { AnalyticsProvider, useAnalytics } from '../react';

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

function createSeededIndexedDb(records: Array<{ id: number; appId: string; event: AnalyticsEvent }>) {
  return {
    open() {
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => ({}),
        close: () => {},
        onclose: null,
        onversionchange: null,
        transaction: () => {
          const tx: Record<string, unknown> = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => ({
              index: () => ({
                getAll: () => {
                  const req: Record<string, unknown> = { result: records, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    if (typeof req.onsuccess === 'function') (req.onsuccess as () => void)();
                    if (typeof tx.oncomplete === 'function') (tx.oncomplete as () => void)();
                  });
                  return req;
                },
              }),
            }),
          };
          return tx;
        },
      };
      const openReq: Record<string, unknown> = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        if (typeof openReq.onsuccess === 'function') (openReq.onsuccess as () => void)();
      });
      return openReq;
    },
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
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = createSeededIndexedDb([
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

    const collector = createCollector();
    const windowAdd = vi.spyOn(window, 'addEventListener');
    const windowRemove = vi.spyOn(window, 'removeEventListener');
    const documentAdd = vi.spyOn(document, 'addEventListener');
    const documentRemove = vi.spyOn(document, 'removeEventListener');

    const mounted = render(
      <StrictMode>
        <AnalyticsProvider appId="sunshade-www" transport={collector.transport} batchSize={1}>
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
});
