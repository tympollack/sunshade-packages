import { describe, it, expect } from 'vitest';
import {
  NamespacedAchievementIdSchema,
  AchievementCategorySchema,
  ComparisonOperatorSchema,
  AchievementCriteriaSchema,
  AchievementDefinitionSchema,
  AchievementTelemetryEventSchema,
  AchievementUnlockEventSchema,
  UnlockPayloadSchema,
  TrackerStateSchema,
} from '../schemas';

describe('@digitalcanopy/achievements schemas', () => {
  it('validates namespaced achievement IDs', () => {
    expect(NamespacedAchievementIdSchema.parse('fire_finger:first_burn')).toBe(
      'fire_finger:first_burn'
    );
    expect(() => NamespacedAchievementIdSchema.parse('invalid-id')).toThrow();
    expect(() => NamespacedAchievementIdSchema.parse('FireFinger:FirstBurn')).toThrow();
    expect(() => NamespacedAchievementIdSchema.parse('app:')).toThrow();
    expect(() => NamespacedAchievementIdSchema.parse(':slug')).toThrow();
    expect(() => NamespacedAchievementIdSchema.parse('a:b:c')).toThrow();
  });

  it('validates categories and comparison operators', () => {
    for (const cat of ['speed', 'mastery', 'survival', 'secret']) {
      expect(AchievementCategorySchema.parse(cat)).toBe(cat);
    }
    expect(() => AchievementCategorySchema.parse('social')).toThrow();

    for (const op of ['eq', 'gte', 'lte']) {
      expect(ComparisonOperatorSchema.parse(op)).toBe(op);
    }
    expect(() => ComparisonOperatorSchema.parse('gt')).toThrow();
  });

  it('validates threshold, cumulative, streak, and compound AST criteria', () => {
    const threshold = {
      type: 'threshold',
      metric: 'stage_clear_ms',
      operator: 'lte',
      targetValue: 12000,
      scope: 'event',
    };
    expect(AchievementCriteriaSchema.parse(threshold)).toEqual(threshold);

    const cumulative = {
      type: 'cumulative',
      metric: 'stages_cleared',
      operator: 'gte',
      targetValue: 5,
    };
    expect(AchievementCriteriaSchema.parse(cumulative)).toEqual(cumulative);

    const streak = {
      type: 'streak',
      metric: 'wall_scrapes',
      operator: 'eq',
      targetValue: 0,
      streakCount: 3,
      resetOnFail: true,
    };
    expect(AchievementCriteriaSchema.parse(streak)).toEqual(streak);

    const compound = {
      type: 'all',
      rules: [
        { type: 'threshold', metric: 'stage_id', operator: 'eq', targetValue: 3 },
        {
          type: 'any',
          rules: [
            { type: 'threshold', metric: 'wall_scrapes', operator: 'eq', targetValue: 0 },
            { type: 'threshold', metric: 'ghost_delta_ms', operator: 'lte', targetValue: -1000 },
          ],
        },
      ],
    };
    expect(AchievementCriteriaSchema.parse(compound)).toEqual(compound);

    expect(() =>
      AchievementCriteriaSchema.parse({ type: 'all', rules: [] })
    ).toThrow();
    expect(() =>
      AchievementCriteriaSchema.parse({
        type: 'streak',
        metric: 'x',
        operator: 'eq',
        targetValue: 1,
        streakCount: 0,
      })
    ).toThrow();
    expect(() =>
      AchievementCriteriaSchema.parse({
        type: 'threshold',
        metric: 'x',
        operator: 'gte',
        targetValue: Number.NaN,
      })
    ).toThrow();
  });

  it('validates AchievementDefinition and rejects mismatched appId prefix', () => {
    const valid = {
      id: 'fire_finger:first_burn',
      appId: 'fire_finger',
      name: 'First Burn',
      description: 'Clear Stage 1.',
      iconAsset: 'flame',
      category: 'mastery',
      points: 50,
      criteria: {
        type: 'threshold',
        metric: 'stage_cleared',
        operator: 'eq',
        targetValue: 1,
      },
      metadata: { stage: 1 },
    };

    expect(AchievementDefinitionSchema.parse(valid)).toEqual(valid);

    expect(() =>
      AchievementDefinitionSchema.parse({
        ...valid,
        appId: 'other_game',
      })
    ).toThrow(/must match appId/);

    expect(() =>
      AchievementDefinitionSchema.parse({
        ...valid,
        points: -10,
      })
    ).toThrow();

    expect(() =>
      AchievementDefinitionSchema.parse({
        ...valid,
        unknownField: true,
      })
    ).toThrow();
  });

  it('validates telemetry events, unlock payloads, and tracker state', () => {
    const telemetry = {
      metric: 'stage_cleared',
      value: 1,
      timestamp: 1700000000000,
      appId: 'fire_finger',
      metrics: { stage_id: 1, clear_time_ms: 9500 },
      tags: { mode: 'campaign', flawless: true },
      context: { runId: 'run-1' },
    };
    expect(AchievementTelemetryEventSchema.parse(telemetry)).toEqual(telemetry);

    expect(() =>
      AchievementTelemetryEventSchema.parse({ ...telemetry, timestamp: -1 })
    ).toThrow();

    const unlock = {
      achievementId: 'fire_finger:speed_demon',
      appId: 'fire_finger',
      name: 'Speed Demon',
      description: 'Clear any stage in under 12 seconds.',
      category: 'speed',
      points: 100,
      iconAsset: 'zap',
      unlockedAt: '2026-12-25T16:00:00.000Z',
      context: { clearTimeMs: 9500 },
    };
    expect(AchievementUnlockEventSchema.parse(unlock)).toEqual(unlock);
    expect(UnlockPayloadSchema).toBe(AchievementUnlockEventSchema);

    expect(() =>
      AchievementUnlockEventSchema.parse({ ...unlock, unlockedAt: 'not-a-date' })
    ).toThrow();

    const state = {
      unlockedIds: ['fire_finger:speed_demon'],
      metrics: { stages_cleared: 1 },
      streaks: { 'fire_finger:flawless': 1 },
      pendingUnlocks: [unlock],
      updatedAt: 1700000000000,
    };
    expect(TrackerStateSchema.parse(state)).toEqual(state);
  });
});
