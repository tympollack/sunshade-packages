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

const PRIVATE_KEY_HEADER_PATTERN = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/g;
const PRIVATE_KEY_SCAN_WINDOW_BYTES = 1024;
const PEM_BASE64_LINE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const PEM_MINIMUM_ENCODED_CHARACTERS = 32;
const PEM_PROC_TYPE_PATTERN = /^Proc-Type:\s*4,ENCRYPTED\s*$/;
const PEM_DEK_INFO_PATTERN = /^DEK-Info:\s*[A-Za-z0-9-]+\s*,\s*[0-9A-Fa-f]+\s*$/;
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

function readEscapedPemSequence(text: string, index: number): { length: number; character: string } | null {
  if (text[index] !== '\\') return null;

  let escapeEnd = index;
  while (text[escapeEnd] === '\\') escapeEnd++;
  if (escapeEnd >= text.length) return null;
  return { length: escapeEnd - index + 1, character: text[escapeEnd] };
}

function readEscapedPemNewline(text: string, index: number): { length: number; character: string } | null {
  const sequence = readEscapedPemSequence(text, index);
  if (sequence?.character !== 'n' && sequence?.character !== 'r') return null;
  return sequence;
}

function readEscapedPemCodePoint(
  text: string,
  index: number,
  sequence: { length: number; character: string }
): { length: number; codePoint: number } | null {
  const digitCount = sequence.character === 'u' ? 4 : sequence.character === 'x' ? 2 : 0;
  if (digitCount === 0) return null;

  const digitsStart = index + sequence.length;
  const digits = text.slice(digitsStart, digitsStart + digitCount);
  if (digits.length !== digitCount || !/^[0-9A-Fa-f]+$/.test(digits)) return null;
  return { length: sequence.length + digitCount, codePoint: Number.parseInt(digits, 16) };
}

function readEscapedPemLineFeed(text: string, index: number): { length: number; character: string } | null {
  const newline = readEscapedPemNewline(text, index);
  if (newline?.character === 'n') return newline;

  const sequence = readEscapedPemSequence(text, index);
  const codePoint = sequence ? readEscapedPemCodePoint(text, index, sequence) : null;
  return codePoint?.codePoint === 10 ? { length: codePoint.length, character: 'n' } : null;
}

function normalizeSerializedPemText(text: string): string {
  let normalized = '';
  let index = 0;

  while (index < text.length) {
    const sequence = readEscapedPemSequence(text, index);
    const codePoint = sequence ? readEscapedPemCodePoint(text, index, sequence) : null;
    if (sequence?.character === '/') {
      normalized += '/';
      index += sequence.length;
      continue;
    }
    if (codePoint?.codePoint === 47) {
      normalized += '/';
      index += codePoint.length;
      continue;
    }
    if (sequence?.character === 't') {
      normalized += '\t';
      index += sequence.length;
      continue;
    }
    if (codePoint?.codePoint === 9) {
      normalized += '\t';
      index += codePoint.length;
      continue;
    }

    let escapedNewline: { length: number; character: string } | null = sequence
      ? readEscapedPemNewline(text, index)
      : null;
    if (!escapedNewline && (codePoint?.codePoint === 10 || codePoint?.codePoint === 13)) {
      escapedNewline = {
        length: codePoint.length,
        character: codePoint.codePoint === 10 ? 'n' : 'r',
      };
    }
    if (!escapedNewline) {
      normalized += text[index];
      index++;
      continue;
    }

    let nextIndex = index + escapedNewline.length;
    if (escapedNewline.character === 'r') {
      const pairedLineFeed = readEscapedPemLineFeed(text, nextIndex);
      if (pairedLineFeed?.character === 'n') {
        nextIndex += pairedLineFeed.length;
      }
    }

    normalized += '\n';
    index = nextIndex;
  }

  return normalized.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function hasPemBase64Body(lines: readonly string[], startLineIndex: number): boolean {
  let encodedCharacters = 0;

  for (let lineIndex = startLineIndex; lineIndex < lines.length; lineIndex++) {
    const compactLine = lines[lineIndex].trim().replace(/[ \t]/g, '');
    if (!compactLine || !PEM_BASE64_LINE_PATTERN.test(compactLine)) break;

    encodedCharacters += compactLine.length;
    if (encodedCharacters >= PEM_MINIMUM_ENCODED_CHARACTERS) return true;
    if (compactLine.endsWith('=')) break;
  }

  return false;
}

function hasEncodedPrivateKeyBody(followingText: string): boolean {
  const normalized = normalizeSerializedPemText(followingText);
  if (!/^[ \t]*\n/.test(normalized)) return false;

  const lines = normalized.slice(normalized.indexOf('\n') + 1).split('\n');
  let lineIndex = 0;
  while (lineIndex < lines.length && lines[lineIndex].trim() === '') lineIndex++;

  const firstLine = (lines[lineIndex] || '').trim();
  if (hasPemBase64Body(lines, lineIndex)) return true;
  if (!PEM_PROC_TYPE_PATTERN.test(firstLine)) return false;

  lineIndex++;
  let hasDekInfo = false;
  let reachedBlankSeparator = false;
  for (; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex].trim();
    if (!line) {
      reachedBlankSeparator = true;
      lineIndex++;
      break;
    }
    if (!PEM_DEK_INFO_PATTERN.test(line)) return false;
    hasDekInfo = true;
  }

  if (!hasDekInfo || !reachedBlankSeparator) return false;
  while (lineIndex < lines.length && lines[lineIndex].trim() === '') lineIndex++;
  return hasPemBase64Body(lines, lineIndex);
}

function scanPrivateKeyBlocks(text: string, source?: string): SecretScanFinding[] {
  const findings: SecretScanFinding[] = [];
  PRIVATE_KEY_HEADER_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PRIVATE_KEY_HEADER_PATTERN.exec(text)) !== null) {
    const bodyStart = match.index + match[0].length;
    const followingText = text.slice(bodyStart, bodyStart + PRIVATE_KEY_SCAN_WINDOW_BYTES);
    if (!hasEncodedPrivateKeyBody(followingText)) continue;

    findings.push({
      kind: 'private-key-block',
      severity: 'critical',
      index: match.index,
      ...(source ? { source } : {}),
      description: 'Private key material is present in scanned text.',
    });
  }

  return findings;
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
    } catch {
      // Malformed or non-JWT base64 payload -- nothing to inspect, not a finding.
    }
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

  findings.push(...scanPrivateKeyBlocks(text, options.source).slice(0, maxPerKind));
  findings.push(...scanSupabaseServiceRoleJwts(text, options.source).slice(0, maxPerKind));
  return findings.sort((a, b) => a.index - b.index || a.kind.localeCompare(b.kind));
}
