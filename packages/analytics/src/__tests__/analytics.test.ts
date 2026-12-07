import { describe, expect, it } from 'vitest';
import { createAnalyticsClient, type AnalyticsEvent } from '../index';

function createCollector() {
  const batches: AnalyticsEvent[][] = [];
  return {
    batches,
    transport: async (events: AnalyticsEvent[]) => {
      batches.push(events);
    },
  };
}

describe('@digitalcanopy/analytics client', () => {
  it('batches valid custom events without cookies or user identifiers', async () => {
    const collector = createCollector();
    const analytics = createAnalyticsClient({
      appId: 'sunshade-www',
      transport: collector.transport,
      batchSize: 2,
    });

    expect(analytics.track('enter_hub_cta_click', { section: 'hero' }, '/')).toBe(true);
    expect(analytics.track('leaderboard_filter_change', { category: 'civic' }, '/')).toBe(true);
    await analytics.teardown();

    expect(collector.batches).toHaveLength(1);
    expect(collector.batches[0]).toHaveLength(2);
    expect(collector.batches[0][0]).toMatchObject({
      appId: 'sunshade-www',
      name: 'enter_hub_cta_click',
      path: '/',
    });
  });

  it('drops events containing credential, wallet, session, or user identity keys', async () => {
    const collector = createCollector();
    const analytics = createAnalyticsClient({
      appId: 'sunshade-www',
      transport: collector.transport,
    });

    expect(analytics.track('public_profile_view', { user_id: 'not-allowed' })).toBe(false);
    expect(analytics.track('public_profile_view', { wallet: 'not-allowed' })).toBe(false);
    expect(analytics.track('public_profile_view', { username: 'allowed-public-handle' })).toBe(true);
    await analytics.teardown();

    expect(collector.batches).toHaveLength(1);
    expect(collector.batches[0]).toHaveLength(1);
    expect(collector.batches[0][0].payload).toEqual({ username: 'allowed-public-handle' });
  });

  it('rejects invalid event names and honors disabled mode', async () => {
    const collector = createCollector();
    const invalid = createAnalyticsClient({ appId: 'sunshade-www', transport: collector.transport });
    expect(invalid.track('Bad Event')).toBe(false);

    const disabled = createAnalyticsClient({
      appId: 'sunshade-www',
      transport: collector.transport,
      enabled: false,
    });
    expect(disabled.track('pageview')).toBe(false);
    await disabled.teardown();
    expect(collector.batches).toHaveLength(0);
  });

  it('sanitizes query strings and camelCase sensitive keys, and copies payloads at enqueue time', async () => {
    const collector = createCollector();
    const analytics = createAnalyticsClient({ appId: 'sunshade-www', transport: collector.transport });
    const payload = { section: 'hero' };

    expect(analytics.track('enter_hub_cta_click', payload, '/?accessToken=secret')).toBe(true);
    expect(analytics.track('enter_hub_cta_click', { accessToken: 'secret' })).toBe(false);
    expect(analytics.track('enter_hub_cta_click', { walletAddress: 'secret' })).toBe(false);
    payload.section = 'mutated';
    await analytics.teardown();

    expect(collector.batches.flat()).toHaveLength(1);
    expect(collector.batches[0][0].path).toBe('/');
    expect(collector.batches[0][0].payload).toEqual({ section: 'hero' });
  });

  it('reports failure when no transport destination exists and limits batches to batchSize', async () => {
    const collector = createCollector();
    const destinationless = createAnalyticsClient({ appId: 'sunshade-www' });
    expect(destinationless.enabled).toBe(false);
    expect(destinationless.track('pageview')).toBe(false);

    const analytics = createAnalyticsClient({ appId: 'sunshade-www', transport: collector.transport, batchSize: 2 });
    analytics.track('pageview', undefined, '/1');
    analytics.track('pageview', undefined, '/2');
    analytics.track('pageview', undefined, '/3');
    await analytics.teardown();

    expect(collector.batches.map((batch) => batch.length)).toEqual([2, 1]);
  });


  it('drains events queued during an active send when teardown runs', async () => {
    const batches: AnalyticsEvent[][] = [];
    let releaseFirstSend!: () => void;
    let markFirstSendEntered!: () => void;
    const firstSend = new Promise<void>((resolve) => {
      releaseFirstSend = resolve;
    });
    const firstSendEntered = new Promise<void>((resolve) => {
      markFirstSendEntered = resolve;
    });
    let sendCount = 0;
    const transport = async (events: AnalyticsEvent[]) => {
      sendCount += 1;
      batches.push(events);
      if (sendCount === 1) {
        markFirstSendEntered();
        await firstSend;
      }
    };
    const analytics = createAnalyticsClient({ appId: 'sunshade-www', transport, batchSize: 1 });

    analytics.track('pageview', undefined, '/first');
    await firstSendEntered;
    analytics.track('pageview', undefined, '/second');
    const teardownPromise = analytics.teardown();
    releaseFirstSend();
    await teardownPromise;

    expect(batches).toHaveLength(2);
    expect(batches.flat().map((event) => event.path)).toEqual(['/first', '/second']);
  });

  it('safely skips browser DOM listeners when window lacks addEventListener (React Native)', async () => {
    const originalWindow = globalThis.window;
    (globalThis as unknown as { window: Record<string, unknown> }).window = {};
    try {
      const collector = createCollector();
      const analytics = createAnalyticsClient({ appId: 'patchwork', transport: collector.transport });
      expect(analytics.pageview('/map')).toBe(true);
      await analytics.teardown();
      expect(collector.batches.flat().map((e) => e.path)).toEqual(['/map']);
    } finally {
      (globalThis as unknown as { window: unknown }).window = originalWindow;
    }
  });

});
