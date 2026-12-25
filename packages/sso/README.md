# @digitalcanopy/sso

Framework-agnostic, zero-dependency Web Crypto authentication primitives designed to run cleanly in Node.js 20+, Next.js (Edge & Server), and Cloudflare Workers.

## Exports

- `@digitalcanopy/sso/hash` — `hashAccessCode`, `verifyAccessCode`, `normalizeAccessCode`, `constantTimeEqual`, `generateHighEntropyToken`
- `@digitalcanopy/sso/otp` — `generateNumericOtp`, `createOtpChallenge`, `verifyOtpChallenge`
- `@digitalcanopy/sso/cookies` — `buildSessionCookieOptions`, `serializeSessionCookie`, `isAllowedCookieDomain`, `PYM_SSO_DOMAIN`, `SUNSHADE_SSO_DOMAIN`
- `@digitalcanopy/sso/roles` — `SSO_ROLES`, `isSsoRole`, `hasRole`, `assertRole`, `RoleAuthorizationError`
