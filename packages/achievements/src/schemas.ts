import { z } from 'zod';
import { AchievementRarity, AchievementRaritySchema } from './rarity';

export { AchievementRaritySchema, type AchievementRarity };

/**
 * Namespaced achievement identifier format: `<app_id>:<achievement_slug>`.
 * Example: `fire_finger:first_burn`
 */
export const NAMESPACED_ACHIEVEMENT_ID_PATTERN = /^[a-z0-9_]+:[a-z0-9_]+$/;

export const NamespacedAchievementIdSchema = z
  .string()
  .min(3)
  .max(120)
  .regex(
    NAMESPACED_ACHIEVEMENT_ID_PATTERN,
    'Achievement ID must match "<app_id>:<slug>" using lowercase alphanumeric characters and underscores'
  );

export type NamespacedAchievementId = z.infer<typeof NamespacedAchievementIdSchema>;

export const AchievementCategorySchema = z.enum([
  'speed',
  'mastery',
  'survival',
  'secret',
  'civic',
  'exploration',
  'community',
  'milestone',
]);

export type AchievementCategory = z.infer<typeof AchievementCategorySchema>;

export const AchievementTrackIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    'trackId must start with alphanumeric and use lowercase alphanumeric, underscore, or hyphen'
  );

export const ComparisonOperatorSchema = z.enum(['eq', 'gte', 'lte']);

export type ComparisonOperator = z.infer<typeof ComparisonOperatorSchema>;

export const ThresholdScopeSchema = z.enum(['event', 'cumulative']);

export type ThresholdScope = z.infer<typeof ThresholdScopeSchema>;

export interface ThresholdCriteria {
  type: 'threshold';
  metric: string;
  operator: ComparisonOperator;
  targetValue: number;
  scope?: ThresholdScope;
}

export interface CumulativeCriteria {
  type: 'cumulative';
  metric: string;
  operator: ComparisonOperator;
  targetValue: number;
}

export interface StreakCriteria {
  type: 'streak';
  metric: string;
  operator: ComparisonOperator;
  targetValue: number;
  streakCount: number;
  resetOnFail?: boolean;
}

export interface CompoundAllCriteria {
  type: 'all';
  rules: AchievementCriteria[];
}

export interface CompoundAnyCriteria {
  type: 'any';
  rules: AchievementCriteria[];
}

export type AchievementCriteria =
  | ThresholdCriteria
  | CumulativeCriteria
  | StreakCriteria
  | CompoundAllCriteria
  | CompoundAnyCriteria;

const NonEmptyMetricSchema = z.string().min(1).max(120);
const FiniteNumberSchema = z.number().finite();

export const ThresholdCriteriaSchema: z.ZodType<ThresholdCriteria> = z
  .object({
    type: z.literal('threshold'),
    metric: NonEmptyMetricSchema,
    operator: ComparisonOperatorSchema,
    targetValue: FiniteNumberSchema,
    scope: ThresholdScopeSchema.optional(),
  })
  .strict();

export const CumulativeCriteriaSchema: z.ZodType<CumulativeCriteria> = z
  .object({
    type: z.literal('cumulative'),
    metric: NonEmptyMetricSchema,
    operator: ComparisonOperatorSchema,
    targetValue: FiniteNumberSchema,
  })
  .strict();

export const StreakCriteriaSchema: z.ZodType<StreakCriteria> = z
  .object({
    type: z.literal('streak'),
    metric: NonEmptyMetricSchema,
    operator: ComparisonOperatorSchema,
    targetValue: FiniteNumberSchema,
    streakCount: z.number().int().min(1),
    resetOnFail: z.boolean().optional(),
  })
  .strict();

export const AchievementCriteriaSchema: z.ZodType<AchievementCriteria> = z.lazy(() =>
  z.union([
    ThresholdCriteriaSchema,
    CumulativeCriteriaSchema,
    StreakCriteriaSchema,
    z
      .object({
        type: z.literal('all'),
        rules: z.array(AchievementCriteriaSchema).min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal('any'),
        rules: z.array(AchievementCriteriaSchema).min(1),
      })
      .strict(),
  ])
);

export const AchievementDefinitionSchema = z
  .object({
    id: NamespacedAchievementIdSchema,
    appId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/, 'appId must use lowercase alphanumeric characters and underscores'),
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    iconAsset: z.string().min(1).max(255).optional(),
    category: AchievementCategorySchema,
    points: z.number().int().min(0),
    rarity: AchievementRaritySchema.optional(),
    trackId: AchievementTrackIdSchema.optional(),
    trackOrder: z.number().int().min(1).optional(),
    trackLabel: z.string().min(1).max(80).optional(),
    serverVerifiedOnly: z.boolean().optional(),
    criteria: AchievementCriteriaSchema,
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .superRefine((def, ctx) => {
    const prefix = def.id.split(':')[0];
    if (prefix !== def.appId) {
      ctx.addIssue({
        code: 'custom',
        path: ['id'],
        message: `Achievement ID prefix "${prefix}" must match appId "${def.appId}"`,
      });
    }
  });

export interface AchievementDefinition {
  id: string;
  appId: string;
  name: string;
  description: string;
  iconAsset?: string;
  category: AchievementCategory;
  points: number;
  rarity?: AchievementRarity;
  trackId?: string;
  trackOrder?: number;
  trackLabel?: string;
  serverVerifiedOnly?: boolean;
  criteria: AchievementCriteria;
  metadata?: Record<string, unknown>;
}

export const AchievementTelemetryEventSchema = z
  .object({
    metric: NonEmptyMetricSchema,
    value: FiniteNumberSchema,
    timestamp: FiniteNumberSchema.nonnegative(),
    appId: z.string().min(1).max(64).optional(),
    metrics: z.record(z.string(), FiniteNumberSchema).optional(),
    tags: z.record(z.string(), z.union([z.string(), z.number().finite(), z.boolean()])).optional(),
    context: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export interface AchievementTelemetryEvent {
  metric: string;
  value: number;
  timestamp: number;
  appId?: string;
  metrics?: Record<string, number>;
  tags?: Record<string, string | number | boolean>;
  context?: Record<string, unknown>;
}

export type TelemetryEvent = AchievementTelemetryEvent;

export const AchievementUnlockEventSchema = z
  .object({
    achievementId: NamespacedAchievementIdSchema,
    appId: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    category: AchievementCategorySchema,
    points: z.number().int().min(0),
    rarity: AchievementRaritySchema.optional(),
    trackId: AchievementTrackIdSchema.optional(),
    trackOrder: z.number().int().min(1).optional(),
    idempotencyKey: z.string().min(1).max(200).optional(),
    iconAsset: z.string().min(1).max(255).optional(),
    unlockedAt: z.iso.datetime(),
    context: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const UnlockPayloadSchema = AchievementUnlockEventSchema;

export interface AchievementUnlockEvent {
  achievementId: string;
  appId: string;
  name: string;
  description: string;
  category: AchievementCategory;
  points: number;
  rarity?: AchievementRarity;
  trackId?: string;
  trackOrder?: number;
  idempotencyKey?: string;
  iconAsset?: string;
  unlockedAt: string;
  context?: Record<string, unknown>;
}

export const TrackerStateSchema = z
  .object({
    unlockedIds: z.array(NamespacedAchievementIdSchema),
    metrics: z.record(z.string(), FiniteNumberSchema),
    streaks: z.record(z.string(), z.number().int().min(0)),
    pendingUnlocks: z.array(AchievementUnlockEventSchema),
    updatedAt: FiniteNumberSchema.nonnegative(),
  })
  .strict();

export interface TrackerState {
  unlockedIds: string[];
  metrics: Record<string, number>;
  streaks: Record<string, number>;
  pendingUnlocks: AchievementUnlockEvent[];
  updatedAt: number;
}
