import { z } from 'zod';

/**
 * Canonical 5-tier rarity enum shared across SunShade achievements and cosmetics
 * (aligned with `CosmeticRarity` in `avatar-studio`).
 */
export const AchievementRaritySchema = z.enum([
  'standard',
  'uncommon',
  'rare',
  'epic',
  'legendary',
]);

export type AchievementRarity = z.infer<typeof AchievementRaritySchema>;

export const ACHIEVEMENT_RARITY_ORDER: readonly AchievementRarity[] = Object.freeze([
  'standard',
  'uncommon',
  'rare',
  'epic',
  'legendary',
]);

export interface RarityOutlineToken {
  rarity: AchievementRarity;
  rank: number;
  label: string;
  borderColor: string;
  glowColor: string;
  backgroundColor: string;
  textColor: string;
}

export type RarityOutlineOverrides = Partial<
  Record<AchievementRarity, Partial<Omit<RarityOutlineToken, 'rarity' | 'rank'>>>
>;

/**
 * Default high-contrast rarity outline tokens suitable for dark surfaces.
 * Consumer apps can override individual colors (e.g., for terminal or daylight themes)
 * via `resolveRarityOutline`.
 */
export const RARITY_OUTLINE_TOKENS: Readonly<Record<AchievementRarity, RarityOutlineToken>> =
  Object.freeze({
    standard: Object.freeze({
      rarity: 'standard',
      rank: 0,
      label: 'STANDARD',
      borderColor: '#64748B',
      glowColor: 'rgba(100, 116, 139, 0.22)',
      backgroundColor: 'rgba(100, 116, 139, 0.12)',
      textColor: '#CBD5E1',
    }),
    uncommon: Object.freeze({
      rarity: 'uncommon',
      rank: 1,
      label: 'UNCOMMON',
      borderColor: '#10B981',
      glowColor: 'rgba(16, 185, 129, 0.28)',
      backgroundColor: 'rgba(16, 185, 129, 0.12)',
      textColor: '#6EE7B7',
    }),
    rare: Object.freeze({
      rarity: 'rare',
      rank: 2,
      label: 'RARE',
      borderColor: '#06B6D4',
      glowColor: 'rgba(6, 182, 212, 0.30)',
      backgroundColor: 'rgba(6, 182, 212, 0.12)',
      textColor: '#67E8F9',
    }),
    epic: Object.freeze({
      rarity: 'epic',
      rank: 3,
      label: 'EPIC',
      borderColor: '#A78BFA',
      glowColor: 'rgba(167, 139, 250, 0.32)',
      backgroundColor: 'rgba(167, 139, 250, 0.14)',
      textColor: '#DDD6FE',
    }),
    legendary: Object.freeze({
      rarity: 'legendary',
      rank: 4,
      label: 'LEGENDARY',
      borderColor: '#F59E0B',
      glowColor: 'rgba(245, 158, 11, 0.36)',
      backgroundColor: 'rgba(245, 158, 11, 0.14)',
      textColor: '#FCD34D',
    }),
  });

/**
 * Deterministic fallback mapping for legacy definitions that omit `rarity`.
 */
export function inferAchievementRarity(points: number): AchievementRarity {
  if (!Number.isFinite(points) || points < 50) return 'standard';
  if (points < 100) return 'uncommon';
  if (points < 200) return 'rare';
  if (points < 400) return 'epic';
  return 'legendary';
}

export function resolveAchievementRarity(
  definition: { rarity?: AchievementRarity; points: number }
): AchievementRarity {
  return definition.rarity ?? inferAchievementRarity(definition.points);
}

export function resolveRarityOutline(
  rarity: AchievementRarity,
  overrides?: RarityOutlineOverrides
): RarityOutlineToken {
  const base = RARITY_OUTLINE_TOKENS[rarity];
  const override = overrides?.[rarity];
  if (!override) {
    return base;
  }
  return {
    ...base,
    ...override,
    rarity: base.rarity,
    rank: base.rank,
  };
}

export function compareRarity(a: AchievementRarity, b: AchievementRarity): number {
  return RARITY_OUTLINE_TOKENS[a].rank - RARITY_OUTLINE_TOKENS[b].rank;
}
