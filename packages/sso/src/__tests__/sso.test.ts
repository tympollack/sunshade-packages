import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PYM_SSO_DOMAIN,
  RoleAuthorizationError,
  SUNSHADE_SSO_DOMAIN,
  assertRole,
  buildSessionCookieOptions,
  constantTimeEqual,
  createOtpChallenge,
  generateHighEntropyToken,
  generateNumericOtp,
  hasRole,
  hashAccessCode,
  isAllowedCookieDomain,
  isSsoRole,
  normalizeAccessCode,
  serializeSessionCookie,
  verifyAccessCode,
  verifyOtpChallenge,
} from '../index';

describe('@digitalcanopy/sso hash helpers', () => {
  it('computes the exact SHA-256 hex digest and verifies with constant-time matching', async () => {
    const hash = await hashAccessCode('DEMO-PORTAL-0001');
    expect(hash).toBe(
      'bebde6dd6d90457b86f8bbeb8d2c5d05db1d8c6764a60803d3c9255c2de86499'
    );
    expect(await verifyAccessCode('DEMO-PORTAL-0001', hash)).toBe(true);
    expect(await verifyAccessCode('DEMO-PORTAL-0001', hash.toUpperCase())).toBe(true);
    expect(await verifyAccessCode('DEMO-PORTAL-0002', hash)).toBe(false);
    expect(await verifyAccessCode('demo-portal-0001', hash)).toBe(false);
  });

  it('rejects malformed or empty stored hashes safely', async () => {
    expect(await verifyAccessCode('DEMO-PORTAL-0001', '')).toBe(false);
    expect(await verifyAccessCode('DEMO-PORTAL-0001', 'not-a-hex-hash')).toBe(false);
    expect(await verifyAccessCode('DEMO-PORTAL-0001', 'a'.repeat(63))).toBe(false);
    expect(await constantTimeEqual('abc', 'abc')).toBe(true);
    expect(await constantTimeEqual('abc', 'abcd')).toBe(false);
  });

  it('normalizes printed access codes and mints high-entropy URL-safe tokens', () => {
    expect(normalizeAccessCode('  sla-6410-0420  ')).toBe('SLA-6410-0420');
    const t1 = generateHighEntropyToken(32);
    const t2 = generateHighEntropyToken(32);
    expect(t1).not.toBe(t2);
    expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(() => generateHighEntropyToken(8)).toThrow(RangeError);
  });
});

describe('@digitalcanopy/sso OTP helpers', () => {
  it('generates unbiased numeric OTPs using crypto.getRandomValues', () => {
    const code6 = generateNumericOtp();
    expect(code6).toMatch(/^\d{6}$/);
    const code8 = generateNumericOtp(8);
    expect(code8).toMatch(/^\d{8}$/);
    expect(() => generateNumericOtp(3)).toThrow(RangeError);
    expect(() => generateNumericOtp(13)).toThrow(RangeError);
  });

  it('creates email-bound OTP challenges and enforces expiry & consumption', async () => {
    const fixedNow = Date.parse('2026-12-25T12:00:00.000Z');
    const challenge = await createOtpChallenge('  GM@ShangriLa.example  ', 600, {
      now: fixedNow,
    });

    expect(challenge.email).toBe('gm@shangrila.example');
    expect(challenge.otpCode).toMatch(/^\d{6}$/);
    expect(challenge.otpHash).toMatch(/^[0-9a-f]{64}$/);
    expect(challenge.expiresAt).toBe('2026-12-25T12:10:00.000Z');

    // Valid before expiry
    expect(
      await verifyOtpChallenge({
        email: 'GM@shangrila.example',
        otpCode: challenge.otpCode,
        storedHash: challenge.otpHash,
        expiresAt: challenge.expiresAt,
        now: fixedNow + 599_000,
      })
    ).toEqual({ valid: true });

    // Wrong email cannot reuse hash
    expect(
      await verifyOtpChallenge({
        email: 'attacker@example.com',
        otpCode: challenge.otpCode,
        storedHash: challenge.otpHash,
        expiresAt: challenge.expiresAt,
        now: fixedNow + 10_000,
      })
    ).toEqual({ valid: false, reason: 'invalid' });

    // Wrong OTP code
    expect(
      await verifyOtpChallenge({
        email: challenge.email,
        otpCode: challenge.otpCode === '000000' ? '111111' : '000000',
        storedHash: challenge.otpHash,
        expiresAt: challenge.expiresAt,
        now: fixedNow + 10_000,
      })
    ).toEqual({ valid: false, reason: 'invalid' });

    // Expired at exact boundary
    expect(
      await verifyOtpChallenge({
        email: challenge.email,
        otpCode: challenge.otpCode,
        storedHash: challenge.otpHash,
        expiresAt: challenge.expiresAt,
        now: fixedNow + 600_000,
      })
    ).toEqual({ valid: false, reason: 'expired' });

    // Consumed challenge cannot be replayed
    expect(
      await verifyOtpChallenge({
        email: challenge.email,
        otpCode: challenge.otpCode,
        storedHash: challenge.otpHash,
        expiresAt: challenge.expiresAt,
        consumedAt: '2026-12-25T12:01:00.000Z',
        now: fixedNow + 120_000,
      })
    ).toEqual({ valid: false, reason: 'consumed' });

    await expect(createOtpChallenge('invalid-email', 600)).rejects.toThrow(TypeError);
    await expect(createOtpChallenge('a@b.com', 0)).rejects.toThrow(RangeError);
  });
});

describe('@digitalcanopy/sso cookie isolation helpers', () => {
  it('enforces HttpOnly, Secure, SameSite=Lax, and explicit isolated domain scoping', () => {
    const pymOpts = buildSessionCookieOptions(PYM_SSO_DOMAIN, 14400);
    expect(pymOpts).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      domain: '.pymenergy.com',
      maxAge: 14400,
    });

    const sunshadeOpts = buildSessionCookieOptions(SUNSHADE_SSO_DOMAIN, 3600);
    expect(sunshadeOpts.domain).toBe('.sunshade.icu');
    expect(sunshadeOpts.domain).not.toBe(pymOpts.domain);

    const header = serializeSessionCookie('pym_portal_session', 'jwt-token', pymOpts);
    expect(header).toContain('pym_portal_session=jwt-token');
    expect(header).toContain('Domain=.pymenergy.com');
    expect(header).toContain('Max-Age=14400');
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain('Secure');
    expect(header).toContain('HttpOnly');

    expect(buildSessionCookieOptions('.pymenergy.com', 0).maxAge).toBe(0);
    expect(() => buildSessionCookieOptions('', 60)).toThrow(TypeError);
    expect(() => buildSessionCookieOptions('.pymenergy.com; foo=bar', 60)).toThrow(
      TypeError
    );
    expect(() => buildSessionCookieOptions('.pymenergy.com', -1)).toThrow(RangeError);
  });

  it('prevents cross-ecosystem hostname matching', () => {
    expect(isAllowedCookieDomain('portal.pymenergy.com', PYM_SSO_DOMAIN)).toBe(true);
    expect(isAllowedCookieDomain('portal-stag.pymenergy.com', PYM_SSO_DOMAIN)).toBe(true);
    expect(isAllowedCookieDomain('pymenergy.com', PYM_SSO_DOMAIN)).toBe(true);
    expect(isAllowedCookieDomain('hub.sunshade.icu', PYM_SSO_DOMAIN)).toBe(false);
    expect(isAllowedCookieDomain('evilpymenergy.com', PYM_SSO_DOMAIN)).toBe(false);
    expect(isAllowedCookieDomain('portal.pymenergy.com', SUNSHADE_SSO_DOMAIN)).toBe(false);
  });
});

describe('@digitalcanopy/sso role guards', () => {
  it('validates typed roles and throws RoleAuthorizationError on disallowed roles', () => {
    expect(isSsoRole('primary_executive')).toBe(true);
    expect(isSsoRole('delegate')).toBe(true);
    expect(isSsoRole('admin')).toBe(true);
    expect(isSsoRole('guest')).toBe(false);
    expect(isSsoRole(null)).toBe(false);

    expect(hasRole({ role: 'primary_executive' }, ['primary_executive', 'admin'])).toBe(true);
    expect(hasRole({ role: 'delegate' }, ['primary_executive', 'admin'])).toBe(false);
    expect(hasRole(null, ['admin'])).toBe(false);

    expect(() => assertRole({ role: 'admin' }, ['primary_executive', 'admin'])).not.toThrow();
    expect(() =>
      assertRole({ role: 'delegate' }, ['primary_executive', 'admin'])
    ).toThrow(RoleAuthorizationError);

    try {
      assertRole({ role: 'delegate' }, ['primary_executive', 'admin']);
    } catch (err) {
      expect(err).toBeInstanceOf(RoleAuthorizationError);
      const authErr = err as RoleAuthorizationError;
      expect(authErr.status).toBe(403);
      expect(authErr.actualRole).toBe('delegate');
      expect(authErr.allowedRoles).toEqual(['primary_executive', 'admin']);
    }
  });
});

describe('@digitalcanopy/sso runtime purity', () => {
  it('contains zero Node-only imports in package source files', () => {
    const srcDir = path.resolve(__dirname, '..');
    const entries = fs.readdirSync(srcDir).filter((name) => name.endsWith('.ts'));
    for (const file of entries) {
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/from\s+['"]crypto['"]/);
      expect(content).not.toMatch(/require\(\s*['"](?:node:)?crypto['"]\s*\)/);
      expect(content).not.toMatch(/\bBuffer\b/);
    }
  });
});
