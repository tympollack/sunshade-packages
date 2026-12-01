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
});
