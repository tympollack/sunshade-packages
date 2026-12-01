# @digitalcanopy/analytics

Cookieless analytics primitives for SunShade public experiences.

The client:

- does not read or write cookies, localStorage, sessionStorage, user identifiers, IP addresses, or browser fingerprints
- batches events in memory and posts them to a caller-provided JSON endpoint
- rejects event payloads containing identity, credential, wallet, token, session, IP, or cookie keys
- exposes a small React provider through `@digitalcanopy/analytics/react`

```ts
import { createAnalyticsClient } from '@digitalcanopy/analytics';

const analytics = createAnalyticsClient({
  appId: 'sunshade-www',
  endpoint: 'https://hub.sunshade.icu/api/public/analytics',
});

analytics.pageview('/');
analytics.track('enter_hub_cta_click', { section: 'hero' });
```
