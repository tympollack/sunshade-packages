// @vitest-environment jsdom

import React, { StrictMode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

describe('AnalyticsProvider lifecycle', () => {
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

    windowAdd.mockRestore();
    windowRemove.mockRestore();
    documentAdd.mockRestore();
    documentRemove.mockRestore();
  });
});
