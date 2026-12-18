import {
  buildContentSecurityPolicy,
  createSunshadeCspDirectives,
  CspDirectives,
  DeploymentEnvironment,
  resolveDeploymentEnvironment,
} from './csp';

export * from './csp';

export interface SecurityHeader {
  key: string;
  value: string;
}

export interface SecurityHeaderEntry {
  source: string;
  headers: SecurityHeader[];
}

export type PermissionsPolicyDirectives = Record<string, readonly string[] | 'self' | 'none' | '*'>;

export interface SecurityHeadersOptions {
  environment?: DeploymentEnvironment;
  csp?: CspDirectives | string | false;
  cspReportOnly?: boolean;
  hsts?: boolean | string;
  frameOptions?: 'DENY' | 'SAMEORIGIN' | false;
  referrerPolicy?: string | false;
  permissionsPolicy?: PermissionsPolicyDirectives | string | false;
  additionalHeaders?: readonly SecurityHeader[];
}

export const DEFAULT_PERMISSIONS_POLICY: PermissionsPolicyDirectives = {
  camera: [],
  microphone: [],
  geolocation: ['self'],
};

export function assertSafeHeader(key: string, value: string): void {
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) {
    throw new Error(`Invalid HTTP header name: ${key}`);
  }
  if (/[\r\n]/.test(value)) {
    throw new Error(`Invalid newline in HTTP header value for ${key}`);
  }
}

function formatPermissionsPolicyToken(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    throw new Error('Permissions-Policy values cannot be empty or contain newlines');
  }
  if (trimmed === 'self' || trimmed === '*') return trimmed;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  return `"${trimmed}"`;
}

export function buildPermissionsPolicy(
  directives: PermissionsPolicyDirectives | string = DEFAULT_PERMISSIONS_POLICY
): string {
  if (typeof directives === 'string') {
    if (/[\r\n]/.test(directives)) {
      throw new Error('Permissions-Policy cannot contain newlines');
    }
    return directives.trim();
  }

  return Object.entries(directives)
    .map(([feature, rawAllowlist]) => {
      const normalizedFeature = feature.trim().toLowerCase();
      if (!/^[a-z][a-z0-9-]*$/.test(normalizedFeature)) {
        throw new Error(`Invalid Permissions-Policy feature: ${feature}`);
      }

      if (rawAllowlist === 'none') return `${normalizedFeature}=()`;
      if (rawAllowlist === 'self') return `${normalizedFeature}=(self)`;
      if (rawAllowlist === '*') return `${normalizedFeature}=*`;

      const values = rawAllowlist.map(formatPermissionsPolicyToken);
      return values.length > 0 ? `${normalizedFeature}=(${values.join(' ')})` : `${normalizedFeature}=()`;
    })
    .join(', ');
}

export function buildSecurityHeaders(options: SecurityHeadersOptions = {}): SecurityHeader[] {
  const environment = options.environment || resolveDeploymentEnvironment();
  const headers: SecurityHeader[] = [];
  const cspInput = options.csp === undefined
    ? createSunshadeCspDirectives({ environment })
    : options.csp;

  if (cspInput !== false) {
    const cspValue = typeof cspInput === 'string'
      ? cspInput.trim()
      : buildContentSecurityPolicy(cspInput);
    if (!cspValue) {
      throw new Error('Content-Security-Policy cannot be empty');
    }
    headers.push({
      key: options.cspReportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
      value: cspValue,
    });
  }

  const hsts = options.hsts ?? environment === 'production';
  if (hsts) {
    headers.push({
      key: 'Strict-Transport-Security',
      value: typeof hsts === 'string' ? hsts : 'max-age=63072000; includeSubDomains; preload',
    });
  }

  headers.push({ key: 'X-Content-Type-Options', value: 'nosniff' });

  if (options.frameOptions !== false) {
    headers.push({ key: 'X-Frame-Options', value: options.frameOptions || 'SAMEORIGIN' });
  }

  if (options.referrerPolicy !== false) {
    headers.push({
      key: 'Referrer-Policy',
      value: options.referrerPolicy || 'strict-origin-when-cross-origin',
    });
  }

  if (options.permissionsPolicy !== false) {
    headers.push({
      key: 'Permissions-Policy',
      value: buildPermissionsPolicy(options.permissionsPolicy || DEFAULT_PERMISSIONS_POLICY),
    });
  }

  for (const header of options.additionalHeaders || []) {
    headers.push({ key: header.key, value: header.value });
  }

  headers.forEach((header) => assertSafeHeader(header.key, header.value));
  return headers;
}

export function renderCloudflarePagesHeaders(entries: readonly SecurityHeaderEntry[]): string {
  return `${entries
    .map((entry) => {
      const source = entry.source.trim();
      if (!source || /[\r\n]/.test(source)) {
        throw new Error('Cloudflare Pages header source cannot be empty or contain newlines');
      }
      const lines = entry.headers.map((header) => {
        assertSafeHeader(header.key, header.value);
        return `  ${header.key}: ${header.value}`;
      });
      return [source, ...lines].join('\n');
    })
    .join('\n\n')}\n`;
}
