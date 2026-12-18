import {
  buildSecurityHeaders,
  SecurityHeaderEntry,
  SecurityHeadersOptions,
} from './headers';

export interface CreateNextSecurityHeadersOptions extends SecurityHeadersOptions {
  source?: string;
  additionalRoutes?: readonly SecurityHeaderEntry[];
}

export function createNextSecurityHeaders(
  options: CreateNextSecurityHeadersOptions = {}
): SecurityHeaderEntry[] {
  const { source = '/(.*)', additionalRoutes = [], ...headerOptions } = options;
  return [
    {
      source,
      headers: buildSecurityHeaders(headerOptions),
    },
    ...additionalRoutes,
  ];
}
