# @digitalcanopy/analytics

Cookieless analytics primitives for SunShade public experiences.

The client:

- does not read or write cookies, localStorage, sessionStorage, user identifiers, IP addresses, or browser fingerprints
- batches events in memory and posts them to a caller-provided JSON endpoint
- rejects event payloads containing identity, credential, wallet, token, session, IP, or cookie keys
- exposes a small React provider through `@digitalcanopy/analytics/react`

React provider lifecycle notes:

- provider-owned clients use reversible teardown, so React Strict Mode replay does not permanently disable the client still in context
- caller-supplied clients are never torn down by the provider; their lifecycle remains with the caller
- browser exit listeners are registered lazily on the first tracked event and removed on teardown

```ts
import { createAnalyticsClient } from '@digitalcanopy/analytics';

const analytics = createAnalyticsClient({
  appId: 'sunshade-www',
  endpoint: 'https://hub.sunshade.icu/api/analytics/public',
});

analytics.pageview('/');
analytics.track('enter_hub_cta_click', { section: 'hero' });
```
