import type { PermissionLevel } from '../types.js';

const RANK: Record<PermissionLevel, number> = { read: 0, draft: 1, full: 2 };

export const PERMISSION_LEVELS = Object.keys(RANK) as PermissionLevel[];

export function isPermissionLevel(value: unknown): value is PermissionLevel {
  return typeof value === 'string' && Object.hasOwn(RANK, value);
}

/** The level that actually applies: the user's choice, limited by the administrator's ceiling. */
export function effectiveLevel(chosen: PermissionLevel, max: PermissionLevel): PermissionLevel {
  return RANK[chosen] <= RANK[max] ? chosen : max;
}

export function allows(level: PermissionLevel, required: PermissionLevel): boolean {
  return RANK[level] >= RANK[required];
}
