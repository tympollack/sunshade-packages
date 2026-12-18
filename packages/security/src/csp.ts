export type DeploymentEnvironment = 'production' | 'staging' | 'preview' | 'development';

export function resolveDeploymentEnvironment(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): DeploymentEnvironment {
  const explicit = (
    env.NEXT_PUBLIC_ENVIRONMENT ||
    env.DEPLOYMENT_ENV ||
    env.APP_ENV ||
    ''
  ).trim().toLowerCase();
  if (explicit === 'production' || explicit === 'prod') return 'production';
  if (explicit === 'staging' || explicit === 'stag') return 'staging';
  if (explicit === 'preview') return 'preview';
  if (explicit === 'development' || explicit === 'dev') return 'development';

  const vercelEnv = (env.VERCEL_ENV || '').trim().toLowerCase();
  if (vercelEnv === 'production') return 'production';
  if (vercelEnv === 'preview') return 'preview';
  if (vercelEnv === 'development') return 'development';

  return (env.NODE_ENV || '').trim().toLowerCase() === 'production' ? 'production' : 'development';
}

export type CspDirectiveValue = string | readonly string[] | true | false | undefined;

export type CspDirectives = Record<string, CspDirectiveValue>;

export interface SunshadeCspOptions {
  environment?: DeploymentEnvironment;
  scriptNonce?: string;
  styleNonce?: string;
  allowInlineScripts?: boolean;
  allowInlineStyles?: boolean;
  allowEval?: boolean;
  additionalScriptSrc?: readonly string[];
  additionalStyleSrc?: readonly string[];
  additionalConnectSrc?: readonly string[];
  additionalImgSrc?: readonly string[];
  additionalMediaSrc?: readonly string[];
  additionalFontSrc?: readonly string[];
  additionalFrameSrc?: readonly string[];
  reportUri?: string;
  includeUpgradeInsecureRequests?: boolean;
}

const DIRECTIVE_ORDER = [
  'default-src',
  'script-src',
  'style-src',
  'style-src-attr',
  'img-src',
  'font-src',
  'connect-src',
  'media-src',
  'object-src',
  'frame-src',
  'worker-src',
  'manifest-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
  'upgrade-insecure-requests',
  'report-uri',
];

const CSP_KEYWORDS = new Set([
  'self',
  'unsafe-inline',
  'unsafe-eval',
  'unsafe-hashes',
  'strict-dynamic',
  'report-sample',
  'none',
]);

function assertDirectiveName(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(normalized)) {
    throw new Error(`Invalid CSP directive name: ${name}`);
  }
  return normalized;
}

export function normalizeCspSource(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error('CSP source values cannot be empty');
  }
  if (/[\s;]/.test(trimmed)) {
    throw new Error('CSP source values cannot contain whitespace or semicolons');
  }

  const unquoted = trimmed.replace(/^'+|'+$/g, '');
  const normalizedKeyword = unquoted.toLowerCase();
  if (CSP_KEYWORDS.has(normalizedKeyword)) {
    return `'${normalizedKeyword}'`;
  }
  if (/^(?:nonce|sha256|sha384|sha512)-[A-Za-z0-9+/_-]+=*$/i.test(unquoted)) {
    return `'${unquoted}'`;
  }
  return trimmed;
}

function valuesFor(value: CspDirectiveValue): string[] | true | null {
  if (value === undefined || value === false) return null;
  if (value === true) return true;
  const rawValues = Array.isArray(value) ? value : [value];
  const normalized = rawValues
    .map((entry) => normalizeCspSource(String(entry)))
    .filter(Boolean);
  return normalized.length > 0 ? Array.from(new Set(normalized)) : null;
}

export function mergeCspDirectives(
  base: CspDirectives,
  ...overrides: Array<CspDirectives | undefined>
): CspDirectives {
  const merged: CspDirectives = {};

  const append = (directives: CspDirectives | undefined) => {
    if (!directives) return;
    for (const [rawName, value] of Object.entries(directives)) {
      const name = assertDirectiveName(rawName);
      if (value === false || value === undefined) {
        delete merged[name];
        continue;
      }

      const incoming = valuesFor(value);
      if (incoming === null) continue;
      if (incoming === true) {
        merged[name] = true;
        continue;
      }

      const existing = valuesFor(merged[name]);
      if (existing === true) continue;
      merged[name] = Array.from(new Set([...(existing || []), ...incoming]));
    }
  };

  append(base);
  overrides.forEach(append);
  return merged;
}

export function buildContentSecurityPolicy(directives: CspDirectives): string {
  const entries = Object.entries(directives).map(([name, value]) => ({
    name: assertDirectiveName(name),
    value: valuesFor(value),
  }));

  entries.sort((a, b) => {
    const indexA = DIRECTIVE_ORDER.indexOf(a.name);
    const indexB = DIRECTIVE_ORDER.indexOf(b.name);
    const rankA = indexA === -1 ? DIRECTIVE_ORDER.length : indexA;
    const rankB = indexB === -1 ? DIRECTIVE_ORDER.length : indexB;
    return rankA - rankB || a.name.localeCompare(b.name);
  });

  return entries
    .filter(({ value }) => value !== null)
    .map(({ name, value }) => (value === true ? name : `${name} ${(value as string[]).join(' ')}`))
    .join('; ');
}

function unique(values: readonly string[]): string[] {
  return Array.from(new Set(values.map((value) => normalizeCspSource(value))));
}

export function createCspNonce(byteLength = 16): string {
  if (byteLength < 16) {
    throw new Error('CSP nonces must use at least 16 random bytes');
  }
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.getRandomValues) {
    throw new Error('globalThis.crypto.getRandomValues is required to create a CSP nonce');
  }
  const bytes = new Uint8Array(byteLength);
  cryptoApi.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createSunshadeCspDirectives(options: SunshadeCspOptions = {}): CspDirectives {
  const environment = options.environment || resolveDeploymentEnvironment();
  const allowInlineScripts = options.allowInlineScripts ?? false;
  const allowInlineStyles = options.allowInlineStyles ?? true;
  const allowEval = options.allowEval ?? environment === 'development';
  const includeUpgrade = options.includeUpgradeInsecureRequests ?? environment === 'production';

  const scriptSrc = unique([
    'self',
    ...(options.scriptNonce ? [`nonce-${options.scriptNonce}`] : []),
    ...(allowInlineScripts ? ['unsafe-inline'] : []),
    ...(allowEval ? ['unsafe-eval'] : []),
    ...(options.additionalScriptSrc || []),
  ]);

  const styleSrc = unique([
    'self',
    ...(options.styleNonce ? [`nonce-${options.styleNonce}`] : []),
    ...(allowInlineStyles ? ['unsafe-inline'] : []),
    ...(options.additionalStyleSrc || []),
  ]);

  const directives: CspDirectives = {
    'default-src': ['self'],
    'script-src': scriptSrc,
    'style-src': styleSrc,
    'img-src': unique(['self', 'data:', 'blob:', 'https:', ...(options.additionalImgSrc || [])]),
    'font-src': unique(['self', 'data:', ...(options.additionalFontSrc || [])]),
    'connect-src': unique([
      'self',
      'https://*.supabase.co',
      'wss://*.supabase.co',
      ...(options.additionalConnectSrc || []),
    ]),
    'media-src': unique(['self', 'blob:', 'https:', ...(options.additionalMediaSrc || [])]),
    'object-src': ['none'],
    'frame-src': unique(['self', ...(options.additionalFrameSrc || [])]),
    'worker-src': ['self', 'blob:'],
    'manifest-src': ['self'],
    'base-uri': ['self'],
    'form-action': ['self'],
    'frame-ancestors': ['self'],
  };

  if (options.styleNonce && allowInlineStyles) {
    directives['style-src-attr'] = unique(['unsafe-inline']);
  }
  if (includeUpgrade) {
    directives['upgrade-insecure-requests'] = true;
  }
  if (options.reportUri) {
    directives['report-uri'] = [options.reportUri];
  }

  return directives;
}

function nonceDirectiveSeed(directives: CspDirectives, name: 'script-src' | 'style-src'): CspDirectiveValue {
  if (directives[name] !== undefined) return directives[name];
  if (directives['default-src'] !== undefined) return directives['default-src'];
  return ['self'];
}

function cspValueIncludes(value: CspDirectiveValue, source: string): boolean {
  const values = valuesFor(value);
  return Array.isArray(values) && values.includes(source);
}

export function applyCspNonce(
  directives: CspDirectives,
  nonce: string,
  options: { script?: boolean; style?: boolean } = {}
): CspDirectives {
  if (!nonce || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(nonce)) {
    throw new Error('CSP nonce must be a non-empty base64/base64url/hex token');
  }
  const nonceValue = `nonce-${nonce}`;
  const next = mergeCspDirectives(directives);
  if (options.script !== false) {
    next['script-src'] = mergeCspDirectives(
      { 'script-src': nonceDirectiveSeed(next, 'script-src') },
      { 'script-src': [nonceValue] }
    )['script-src'];
  }
  if (options.style) {
    const styleSeed = nonceDirectiveSeed(next, 'style-src');
    const allowsInlineStyleAttributes = cspValueIncludes(styleSeed, "'unsafe-inline'");
    next['style-src'] = mergeCspDirectives(
      { 'style-src': styleSeed },
      { 'style-src': [nonceValue] }
    )['style-src'];
    if (allowsInlineStyleAttributes && next['style-src-attr'] === undefined) {
      next['style-src-attr'] = unique(['unsafe-inline']);
    }
  }
  return next;
}
