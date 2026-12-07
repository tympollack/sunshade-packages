# @digitalcanopy/analytics

Cookieless analytics primitives for SunShade public experiences and local-first apps.

The client:

- does not read or write cookies, localStorage, sessionStorage, user identifiers, IP addresses, or browser fingerprints
- batches events in memory, buffers them in an IndexedDB offline queue when available, and auto-flushes on `online` recovery
- rejects event payloads containing identity, credential, wallet, token, session, IP, or cookie keys
- exposes a small React provider through `@digitalcanopy/analytics/react`

React provider lifecycle notes:

- provider-owned clients use reversible teardown, so React Strict Mode replay does not permanently disable the client still in context
- caller-supplied clients are never torn down by the provider; their lifecycle remains with the caller
- browser exit and `online` listeners are registered lazily on the first tracked event (or hydrated offline backlog) and removed on teardown

```ts
import { createAnalyticsClient } from '@digitalcanopy/analytics';

const analytics = createAnalyticsClient({
  appId: 'sunshade-www',
  endpoint: 'https://hub.sunshade.icu/api/analytics/public',
});

analytics.pageview('/');
analytics.track('enter_hub_cta_click', { section: 'hero' });
```
