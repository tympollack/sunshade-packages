import React, { createContext, useContext, useEffect, useMemo } from 'react';
import {
  createAnalyticsClient,
  type AnalyticsClient,
  type AnalyticsClientConfig,
  type AnalyticsEventName,
  type AnalyticsPayload,
} from './index';

const AnalyticsContext = createContext<AnalyticsClient | null>(null);

export interface AnalyticsProviderProps extends Omit<AnalyticsClientConfig, 'appId'> {
  appId: string;
  client?: AnalyticsClient;
  children?: React.ReactNode;
}

export function AnalyticsProvider({
  appId,
  client,
  children,
  endpoint,
  enabled,
  transport,
  batchSize,
  flushIntervalMs,
}: AnalyticsProviderProps) {
  const analytics = useMemo(
    () =>
      client ||
      createAnalyticsClient({
        appId,
        endpoint,
        enabled,
        transport,
        batchSize,
        flushIntervalMs,
      }),
    [appId, batchSize, client, enabled, endpoint, flushIntervalMs, transport]
  );

  useEffect(() => {
    return () => {
      void analytics.teardown();
    };
  }, [analytics]);

  return React.createElement(AnalyticsContext.Provider, { value: analytics }, children);
}

export function useAnalytics(): AnalyticsClient {
  const analytics = useContext(AnalyticsContext);
  if (!analytics) {
    throw new Error('useAnalytics must be used inside AnalyticsProvider');
  }
  return analytics;
}

export function useAnalyticsPageview(path: string): void {
  const analytics = useAnalytics();
  useEffect(() => {
    analytics.pageview(path);
  }, [analytics, path]);
}

export function useAnalyticsEvent(): (name: AnalyticsEventName, payload?: AnalyticsPayload) => boolean {
  const analytics = useAnalytics();
  return (name, payload) => analytics.track(name, payload);
}
