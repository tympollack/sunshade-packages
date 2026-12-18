export type EnvExposureSeverity = 'critical' | 'high' | 'medium';

export interface EnvExposureFinding {
  name: string;
  publicPrefix: string;
  severity: EnvExposureSeverity;
  rule: string;
  recommendation: string;
}

export interface AuditPublicEnvOptions {
  prefixes?: readonly string[];
  allowlist?: readonly (string | RegExp)[];
}

export const DEFAULT_PUBLIC_ENV_PREFIXES = ['NEXT_PUBLIC_', 'EXPO_PUBLIC_', 'VITE_'] as const;

function isAllowlisted(name: string, allowlist: readonly (string | RegExp)[]): boolean {
  return allowlist.some((entry) => typeof entry === 'string' ? entry === name : entry.test(name));
}

function isIntentionallyPublicKey(name: string): boolean {
  return (
    name.endsWith('_PUBLIC_KEY') ||
    name.endsWith('_PUBLISHABLE_KEY') ||
    name.endsWith('_ANON_KEY') ||
    name === 'NEXT_PUBLIC_SUPABASE_URL' ||
    name === 'EXPO_PUBLIC_SUPABASE_URL' ||
    name === 'VITE_SUPABASE_URL'
  );
}

function classifyName(name: string): { severity: EnvExposureSeverity; rule: string } | null {
  const normalized = name.toUpperCase();

  if (/(SERVICE_ROLE|SERVICE_ACCOUNT|PRIVATE_KEY|PRIVATE_TOKEN)/.test(normalized)) {
    return { severity: 'critical', rule: 'service-or-private-credential' };
  }
  if (/(^|_)(SECRET|PASSWORD|PASSPHRASE|CREDENTIALS?)(_|$)/.test(normalized)) {
    return { severity: 'critical', rule: 'secret-or-password-name' };
  }
  if (/(SIGNING|ENCRYPTION|JWT|SESSION|AUTH|ACCESS|API)_KEY/.test(normalized)) {
    return { severity: 'high', rule: 'key-credential-name' };
  }
  if (/(^|_)(ACCESS|AUTH|SESSION|REFRESH|API|BEARER)?_?TOKEN(_|$)/.test(normalized)) {
    return { severity: 'high', rule: 'token-credential-name' };
  }
  if (/(^|_)API_KEY(_|$)/.test(normalized)) {
    return { severity: 'high', rule: 'api-key-name' };
  }
  if (/(^|_)KEY(_|$)/.test(normalized)) {
    return { severity: 'medium', rule: 'generic-key-name' };
  }

  return null;
}

export function auditPublicEnv(
  env: Record<string, string | undefined>,
  options: AuditPublicEnvOptions = {}
): EnvExposureFinding[] {
  const prefixes = options.prefixes || DEFAULT_PUBLIC_ENV_PREFIXES;
  const findings: EnvExposureFinding[] = [];

  for (const name of Object.keys(env).sort()) {
    const publicPrefix = prefixes.find((prefix) => name.startsWith(prefix));
    if (!publicPrefix) continue;
    if (isIntentionallyPublicKey(name)) continue;
    if (isAllowlisted(name, options.allowlist || [])) continue;

    const classification = classifyName(name);
    if (!classification) continue;

    findings.push({
      name,
      publicPrefix,
      severity: classification.severity,
      rule: classification.rule,
      recommendation: 'Move this value to a server-only environment variable, rotate it if it was ever deployed to a client bundle, and verify its required scopes.',
    });
  }

  return findings;
}

export function assertNoSensitivePublicEnv(
  env: Record<string, string | undefined>,
  options: AuditPublicEnvOptions = {}
): void {
  const findings = auditPublicEnv(env, options);
  if (findings.length > 0) {
    const names = findings.map((finding) => finding.name).join(', ');
    throw new Error(`Sensitive public environment variables detected: ${names}`);
  }
}
