export type SecretScanSeverity = 'critical' | 'high';

export interface SecretScanFinding {
  kind: string;
  severity: SecretScanSeverity;
  index: number;
  source?: string;
  description: string;
}

export interface SecretScanOptions {
  source?: string;
  maxFindingsPerKind?: number;
}

interface SecretPattern {
  kind: string;
  severity: SecretScanSeverity;
  pattern: RegExp;
  description: string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    kind: 'private-key-block',
    severity: 'critical',
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g,
    description: 'Private key material is present in scanned text.',
  },
  {
    kind: 'aws-access-key-id',
    severity: 'critical',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    description: 'AWS access key identifier is present in scanned text.',
  },
  {
    kind: 'openai-api-key',
    severity: 'critical',
    pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g,
    description: 'OpenAI API key material is present in scanned text.',
  },
  {
    kind: 'github-token',
    severity: 'critical',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
    description: 'GitHub token material is present in scanned text.',
  },
  {
    kind: 'stripe-secret-key',
    severity: 'critical',
    pattern: /\b[rs]k_live_[A-Za-z0-9]{16,}\b/g,
    description: 'Stripe live secret key material is present in scanned text.',
  },
  {
    kind: 'slack-token',
    severity: 'critical',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{20,}/g,
    description: 'Slack token material is present in scanned text.',
  },
  {
    kind: 'supabase-secret-key',
    severity: 'critical',
    pattern: /\bsb_secret_[A-Za-z0-9_-]{20,}/g,
    description: 'Supabase secret API key material is present in scanned text.',
  },
  {
    kind: 'resend-api-key',
    severity: 'high',
    pattern: /\bre_[A-Za-z0-9_-]{20,}/g,
    description: 'Resend API key material is present in scanned text.',
  },
];

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;

function decodeBase64Url(segment: string): string | null {
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    if (typeof atob === 'function') {
      const binary = atob(padded);
      return decodeURIComponent(
        binary
          .split('')
          .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
          .join('')
      );
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
  } catch {
    return null;
  }
  return null;
}

function scanSupabaseServiceRoleJwts(text: string, source?: string): SecretScanFinding[] {
  const findings: SecretScanFinding[] = [];
  JWT_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = JWT_PATTERN.exec(text)) !== null) {
    const token = match[0];
    const payloadSegment = token.split('.')[1];
    const decoded = payloadSegment ? decodeBase64Url(payloadSegment) : null;
    if (!decoded) continue;

    try {
      const payload = JSON.parse(decoded) as { role?: unknown; iss?: unknown };
      if (payload.role === 'service_role') {
        findings.push({
          kind: 'supabase-service-role-jwt',
          severity: 'critical',
          index: match.index,
          ...(source ? { source } : {}),
          description: 'Supabase service_role JWT is present in scanned text.',
        });
      }
    } catch {}
  }

  return findings;
}

export function scanTextForExposedSecrets(
  text: string,
  options: SecretScanOptions = {}
): SecretScanFinding[] {
  const findings: SecretScanFinding[] = [];
  const maxPerKind = options.maxFindingsPerKind ?? 20;

  for (const secretPattern of SECRET_PATTERNS) {
    secretPattern.pattern.lastIndex = 0;
    let count = 0;
    let match: RegExpExecArray | null;
    while ((match = secretPattern.pattern.exec(text)) !== null && count < maxPerKind) {
      findings.push({
        kind: secretPattern.kind,
        severity: secretPattern.severity,
        index: match.index,
        ...(options.source ? { source: options.source } : {}),
        description: secretPattern.description,
      });
      count++;
    }
  }

  findings.push(...scanSupabaseServiceRoleJwts(text, options.source).slice(0, maxPerKind));
  return findings.sort((a, b) => a.index - b.index || a.kind.localeCompare(b.kind));
}
