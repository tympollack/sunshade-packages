export const SSO_ROLES = ['primary_executive', 'delegate', 'admin'] as const;

export type SsoRole = (typeof SSO_ROLES)[number];

export interface SsoSessionLike {
  role: string;
  [key: string]: unknown;
}

const SSO_ROLE_SET = new Set<string>(SSO_ROLES);

export class RoleAuthorizationError extends Error {
  readonly status = 403;
  readonly code = 'FORBIDDEN';
  readonly allowedRoles: readonly SsoRole[];
  readonly actualRole: string | null;

  constructor(
    allowedRoles: readonly SsoRole[],
    actualRole: string | null,
    message?: string
  ) {
    super(
      message ??
        `Forbidden: requires one of [${allowedRoles.join(', ')}].`
    );
    this.name = 'RoleAuthorizationError';
    this.allowedRoles = allowedRoles;
    this.actualRole = actualRole;
  }
}

export function isSsoRole(role: unknown): role is SsoRole {
  return typeof role === 'string' && SSO_ROLE_SET.has(role);
}

export function hasRole(
  session: SsoSessionLike | null | undefined,
  allowedRoles: readonly SsoRole[]
): boolean {
  if (!session || !isSsoRole(session.role)) {
    return false;
  }
  return allowedRoles.includes(session.role);
}

/**
 * Throws `RoleAuthorizationError` (HTTP 403) unless `session.role` is one of
 * the explicitly permitted SSO roles.
 */
export function assertRole<T extends SsoSessionLike>(
  session: T | null | undefined,
  allowedRoles: readonly SsoRole[]
): asserts session is T & { role: SsoRole } {
  if (!hasRole(session, allowedRoles)) {
    throw new RoleAuthorizationError(allowedRoles, session?.role ?? null);
  }
}
