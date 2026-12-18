# @digitalcanopy/security

Shared web-security primitives for SunShade ecosystem applications.

The package provides:

- hardened response-header construction
- composable Content Security Policy builders
- Next.js `headers()` adapters
- Cloudflare Pages `_headers` rendering
- public environment-variable exposure audits
- high-confidence secret scanning for client bundles and static output
- the `sunshade-security-audit` CLI

It does not mutate GitHub, Vercel, Cloudflare, or Supabase control-plane settings. Provider changes should remain operator-reviewed or IaC-backed.

Node.js 20 or newer is the supported server and CLI runtime. `createCspNonce()` uses the global Web Crypto API, which is available by default in Node.js 20+ and modern browser/edge runtimes.

## Response headers

```ts
import { buildSecurityHeaders } from '@digitalcanopy/security';

const headers = buildSecurityHeaders({
  environment: 'production',
});
```

The production baseline includes:

- `Content-Security-Policy`
- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: SAMEORIGIN`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(self)`

Verify every apex and subdomain is HTTPS-ready before keeping `includeSubDomains; preload`. Apps that must be embedded can use `frameOptions: false` plus a carefully scoped CSP `frame-ancestors` policy.

## Content Security Policy

```ts
import {
  buildContentSecurityPolicy,
  createSunshadeCspDirectives,
} from '@digitalcanopy/security';

const directives = createSunshadeCspDirectives({
  environment: 'production',
  additionalConnectSrc: ['https://api.example.com'],
  additionalImgSrc: ['https://media.example.com'],
});

const csp = buildContentSecurityPolicy(directives);
```

The baseline intentionally omits `'unsafe-inline'` from `script-src`. It permits inline styles because several current SunShade UI paths depend on inline style attributes. Tighten style handling per app after validation.

A static CSP in `next.config` can break Next.js runtime inline scripts. Prefer `cspReportOnly: true` during rollout, then either validate that the app works with the static policy or move to nonce-based middleware. `createCspNonce()` and `applyCspNonce()` provide the nonce primitives without tying the package to a Next.js runtime dependency.

When a style nonce is present and inline style attributes are allowed, the helpers express attribute permission through `style-src-attr` separately from the nonce-bearing style-element policy. This avoids browsers discarding `'unsafe-inline'` in `style-src` and accidentally blocking style attributes. `applyCspNonce()` also seeds missing `script-src` or `style-src` directives from `default-src` before adding the nonce so inherited sources are not dropped.

## Next.js usage

CommonJS config:

```js
const { createNextSecurityHeaders } = require('@digitalcanopy/security/next');

module.exports = {
  async headers() {
    return createNextSecurityHeaders({
      cspReportOnly: process.env.SECURITY_CSP_REPORT_ONLY === 'true',
      additionalRoutes: [
        {
          source: '/reset-password/:path*',
          headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
        },
      ],
    });
  },
};
```

ESM/TypeScript config:

```ts
import { createNextSecurityHeaders } from '@digitalcanopy/security/next';

export default {
  async headers() {
    return createNextSecurityHeaders();
  },
};
```

## Cloudflare Pages `_headers`

```ts
import {
  buildSecurityHeaders,
  renderCloudflarePagesHeaders,
} from '@digitalcanopy/security';

const file = renderCloudflarePagesHeaders([
  { source: '/*', headers: buildSecurityHeaders() },
]);
```

This is useful for static properties that cannot use `next.config` headers. Confirm the actual hosting layer before applying it; Cloudflare Transform Rules or Worker middleware may be a better fit for some properties.

## Public environment audit

```ts
import { auditPublicEnv } from '@digitalcanopy/security/env';

const findings = auditPublicEnv(process.env);
```

The audit checks `NEXT_PUBLIC_`, `EXPO_PUBLIC_`, and `VITE_` names for service-role credentials, private keys, secrets, tokens, passwords, signing keys, encryption keys, and generic key material. Intentionally public keys such as Supabase anon keys, VAPID public keys, and publishable keys are ignored by default.

Findings include variable names and rules only. They never include environment values.

Use `allowlist` only after confirming a public credential is designed for browser use and tightly scoped:

```ts
auditPublicEnv(process.env, {
  allowlist: ['NEXT_PUBLIC_MAPBOX_TOKEN'],
});
```

## Client-bundle secret scan

Programmatic file scanning is available from the Node-only subpath:

```ts
import { scanPathsForExposedSecrets } from '@digitalcanopy/security/scan';

const result = scanPathsForExposedSecrets(['.next/static', 'out'], {
  cwd: process.cwd(),
});
```

The scanner uses high-confidence detectors for private keys, AWS access key IDs, OpenAI keys, GitHub tokens, Stripe live secret keys, Slack tokens, Resend keys, Supabase `service_role` JWTs, and Supabase `sb_secret_` keys. Private-key detection requires encoded key material rather than a bare delimiter and recognizes raw PEM, JavaScript/JSON-escaped, source-map-embedded, and traditional encrypted PEM layouts. It is not a substitute for GitHub Secret Scanning or provider-side secret scanning.

Eligible files larger than `maxFileBytes` are reported in `oversizedFiles` as incomplete scan coverage. Increase the limit only when the artifact is expected to exceed the default and the scan runtime remains acceptable. If no files are scanned, the result includes a `zero-files-scanned` coverage issue so CI does not pass without inspecting artifacts.

Relative input paths are resolved against the supplied `cwd`, making workspace-local artifact paths deterministic when the scanner is invoked from a monorepo root or package directory.

## CLI

```bash
npx sunshade-security-audit env
npx sunshade-security-audit scan .next/static out --json
```

Commands:

- `env` audits public environment variable names.
- `scan` recursively scans `.js`, `.mjs`, `.cjs`, `.html`, `.htm`, `.json`, and `.map` files while skipping `node_modules`, `.git`, coverage, Turbo cache, and Next.js cache directories.

The CLI exits non-zero when findings, scan errors, oversized eligible artifacts, or zero-file scan coverage exist. Output contains variable names, finding kinds, file paths, and string indexes only; it never prints secret values.

## Rollout guidance

1. Deploy CSP in report-only mode first.
2. Validate login, auth callbacks, server actions, realtime websockets, service workers, media/images, R2 assets, and payment or embed flows.
3. Resolve violations with precise origins or nonces rather than broad `'unsafe-inline'` / `'unsafe-eval'` exceptions.
4. Promote CSP to enforcement in staging, then production.
5. Scan preview and production client bundles before marking the Vercel security task complete.
