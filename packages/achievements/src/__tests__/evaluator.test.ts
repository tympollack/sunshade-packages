import { describe, it, expect } from 'vitest';
import { AchievementEvaluator } from '../evaluator';
import type { AchievementDefinition, StreakCriteria } from '../schemas';

const SAMPLE_DEFS: AchievementDefinition[] = [
  {
    id: 'fire_finger:first_burn',
    appId: 'fire_finger',
    name: 'First Burn',
    description: 'Clear Stage 1.',
    iconAsset: 'flame',
    category: 'mastery',
    points: 50,
    criteria: {
      type: 'threshold',
      metric: 'stage_1_cleared',
      operator: 'eq',
      targetValue: 1,
    },
  },
  {
    id: 'fire_finger:speed_demon',
    appId: 'fire_finger',
    name: 'Speed Demon',
    description: 'Clear a stage in under 12 seconds.',
    category: 'speed',
    points: 100,
    criteria: {
      type: 'threshold',
      metric: 'clear_time_ms',
      operator: 'lte',
      targetValue: 11999,
      scope: 'event',
    },
  },
  {
    id: 'fire_finger:marathon',
    appId: 'fire_finger',
    name: 'Marathon',
    description: 'Clear 5 total stages.',
    category: 'mastery',
    points: 120,
    criteria: {
      type: 'cumulative',
      metric: 'stages_cleared',
      operator: 'gte',
      targetValue: 5,
    },
  },
  {
    id: 'fire_finger:hot_streak',
    appId: 'fire_finger',
    name: 'Hot Streak',
    description: 'Achieve 3 zero-scrape runs in a row.',
    category: 'survival',
    points: 200,
    criteria: {
      type: 'streak',
      metric: 'wall_scrapes',
      operator: 'eq',
      targetValue: 0,
      streakCount: 3,
      resetOnFail: true,
    },
  },
  {
    id: 'fire_finger:flawless_stage3',
    appId: 'fire_finger',
    name: 'Flawless Stage 3',
    description: 'Clear Stage 3 with 0 wall scrapes.',
    category: 'survival',
    points: 150,
    criteria: {
      type: 'all',
      rules: [
        { type: 'threshold', metric: 'stage_id', operator: 'eq', targetValue: 3 },
        { type: 'threshold', metric: 'wall_scrapes', operator: 'eq', targetValue: 0 },
      ],
    },
  },
];

describe('AchievementEvaluator', () => {
  it('evaluates eq/gte/lte thresholds idempotently without duplicate unlocks', () => {
    const evaluator = new AchievementEvaluator(SAMPLE_DEFS);

    const first = evaluator.recordTelemetry({
      metric: 'stage_1_cleared',
      value: 1,
      timestamp: 1000,
      context: { stageId: 1 },
    });
    expect(first).toHaveLength(1);
    expect(first[0].achievementId).toBe('fire_finger:first_burn');
    expect(first[0].points).toBe(50);
    expect(first[0].iconAsset).toBe('flame');
    expect(first[0].context).toEqual({ stageId: 1 });

    // Duplicate crossing emits nothing
    const duplicate = evaluator.recordTelemetry({
      metric: 'stage_1_cleared',
      value: 1,
      timestamp: 2000,
    });
    expect(duplicate).toHaveLength(0);
    expect(evaluator.isUnlocked('fire_finger:first_burn')).toBe(true);

    // lte check: 12000 misses, 11999 unlocks
    expect(
      evaluator.recordTelemetry({ metric: 'clear_time_ms', value: 12000, timestamp: 3000 })
    ).toHaveLength(0);
    const speedUnlock = evaluator.recordTelemetry({
      metric: 'clear_time_ms',
      value: 11999,
      timestamp: 4000,
    });
    expect(speedUnlock.map((u) => u.achievementId)).toEqual(['fire_finger:speed_demon']);
  });

  it('tracks cumulative metrics across ticks', () => {
    const evaluator = new AchievementEvaluator(SAMPLE_DEFS);

    for (let i = 0; i < 4; i++) {
      expect(
        evaluator.recordTelemetry({ metric: 'stages_cleared', value: 1, timestamp: 100 * i })
      ).toHaveLength(0);
    }
    expect(evaluator.getMetricValue('stages_cleared')).toBe(4);

    const unlocked = evaluator.recordTelemetry({
      metric: 'stages_cleared',
      value: 1,
      timestamp: 500,
    });
    expect(unlocked.map((u) => u.achievementId)).toEqual(['fire_finger:marathon']);
  });

  it('tracks streak counters and resets on failure', () => {
    const evaluator = new AchievementEvaluator(SAMPLE_DEFS);

    expect(
      evaluator.recordTelemetry({ metric: 'wall_scrapes', value: 0, timestamp: 1 })
    ).toHaveLength(0);
    expect(
      evaluator.recordTelemetry({ metric: 'wall_scrapes', value: 0, timestamp: 2 })
    ).toHaveLength(0);
    // Break streak
    expect(
      evaluator.recordTelemetry({ metric: 'wall_scrapes', value: 1, timestamp: 3 })
    ).toHaveLength(0);
    // Needs 3 fresh consecutive clean runs
    expect(
      evaluator.recordTelemetry({ metric: 'wall_scrapes', value: 0, timestamp: 4 })
    ).toHaveLength(0);
    expect(
      evaluator.recordTelemetry({ metric: 'wall_scrapes', value: 0, timestamp: 5 })
    ).toHaveLength(0);
    const unlocked = evaluator.recordTelemetry({
      metric: 'wall_scrapes',
      value: 0,
      timestamp: 6,
    });
    expect(unlocked.map((u) => u.achievementId)).toEqual(['fire_finger:hot_streak']);
  });

  it('evaluates compound event-scoped rules without false cross-tick triggers', () => {
    const evaluator = new AchievementEvaluator(SAMPLE_DEFS);

    expect(
      evaluator.recordTelemetry({ metric: 'stage_id', value: 3, timestamp: 10 })
    ).toHaveLength(0);
    expect(
      evaluator.recordTelemetry({ metric: 'wall_scrapes', value: 0, timestamp: 20 })
    ).toHaveLength(0);
    expect(evaluator.isUnlocked('fire_finger:flawless_stage3')).toBe(false);

    const unlocked = evaluator.recordTelemetry({
      metric: 'stage_clear',
      value: 1,
      timestamp: 30,
      metrics: { stage_id: 3, wall_scrapes: 0 },
    });
    expect(unlocked.map((u) => u.achievementId)).toEqual(['fire_finger:flawless_stage3']);
  });

  it('isolates definitions and cumulative counters by appId', () => {
    const multiAppDefs: AchievementDefinition[] = [
      {
        id: 'app_a:first_clear',
        appId: 'app_a',
        name: 'App A First Clear',
        description: 'Clear 1 stage in App A.',
        category: 'mastery',
        points: 10,
        criteria: { type: 'cumulative', metric: 'stage_cleared', operator: 'gte', targetValue: 1 },
      },
      {
        id: 'app_b:first_clear',
        appId: 'app_b',
        name: 'App B First Clear',
        description: 'Clear 1 stage in App B.',
        category: 'mastery',
        points: 10,
        criteria: { type: 'cumulative', metric: 'stage_cleared', operator: 'gte', targetValue: 1 },
      },
    ];
    const evaluator = new AchievementEvaluator(multiAppDefs);

    const unlockedA = evaluator.recordTelemetry({
      appId: 'app_a',
      metric: 'stage_cleared',
      value: 1,
      timestamp: 100,
    });
    expect(unlockedA.map((u) => u.achievementId)).toEqual(['app_a:first_clear']);
    expect(evaluator.isUnlocked('app_b:first_clear')).toBe(false);
    expect(evaluator.getMetricValue('stage_cleared', 'app_a')).toBe(1);
    expect(evaluator.getMetricValue('stage_cleared', 'app_b')).toBe(0);
  });

  it('does not double-count shared StreakCriteria object references', () => {
    const sharedStreak: StreakCriteria = {
      type: 'streak',
      metric: 'clean_run',
      operator: 'eq',
      targetValue: 1,
      streakCount: 2,
      resetOnFail: true,
    };
    const defs: AchievementDefinition[] = [
      {
        id: 'game:streak_plain',
        appId: 'game',
        name: 'Plain Streak',
        description: 'Two clean runs in a row.',
        category: 'survival',
        points: 50,
        criteria: sharedStreak,
      },
      {
        id: 'game:streak_bonus',
        appId: 'game',
        name: 'Bonus Streak',
        description: 'Two clean runs in a row with bonus.',
        category: 'survival',
        points: 75,
        criteria: {
          type: 'all',
          rules: [
            sharedStreak,
            { type: 'threshold', metric: 'bonus', operator: 'eq', targetValue: 1 },
          ],
        },
      },
    ];

    const evaluator = new AchievementEvaluator(defs);
    // Single clean run must NOT increment shared streak twice
    const tick1 = evaluator.recordTelemetry({
      appId: 'game',
      metric: 'clean_run',
      value: 1,
      timestamp: 1,
      metrics: { bonus: 1 },
    });
    expect(tick1).toHaveLength(0);

    // Second clean run unlocks both cleanly
    const tick2 = evaluator.recordTelemetry({
      appId: 'game',
      metric: 'clean_run',
      value: 1,
      timestamp: 2,
      metrics: { bonus: 1 },
    });
    expect(tick2.map((u) => u.achievementId).sort()).toEqual([
      'game:streak_bonus',
      'game:streak_plain',
    ]);
  });

  it('supports exportState, hydrateState (including bare legacy metric keys), and reset', () => {
    const source = new AchievementEvaluator(SAMPLE_DEFS);
    source.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 100 });
    source.recordTelemetry({ metric: 'stages_cleared', value: 2, timestamp: 200 });

    const snapshot = source.exportState();
    const restored = new AchievementEvaluator(SAMPLE_DEFS);
    restored.hydrateState({
      ...snapshot,
      metrics: { stages_cleared: 3 },
    });

    expect(restored.isUnlocked('fire_finger:first_burn')).toBe(true);
    expect(restored.getMetricValue('stages_cleared')).toBe(3);

    restored.reset();
    expect(restored.isUnlocked('fire_finger:first_burn')).toBe(false);
    expect(restored.getMetricValue('stages_cleared')).toBe(0);

    const reUnlocked = restored.recordTelemetry({
      metric: 'stage_1_cleared',
      value: 1,
      timestamp: 300,
    });
    expect(reUnlocked).toHaveLength(1);
  });

  it('returns the shared empty array reference and averages < 0.1ms over 10,000 ticks', () => {
    const evaluator = new AchievementEvaluator(SAMPLE_DEFS);
    const noopEvent = { metric: 'finger_velocity', value: 420, timestamp: 1000 };

    const refA = evaluator.recordTelemetry(noopEvent);
    const refB = evaluator.recordTelemetry(noopEvent);
    expect(refA).toBe(refB);
    expect(refA).toHaveLength(0);

    const iterations = 10_000;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      evaluator.recordTelemetry({
        metric: 'wall_scrapes',
        value: 2,
        timestamp: 2000 + i,
      });
    }
    const elapsedMs = performance.now() - start;
    const avgMs = elapsedMs / iterations;
    expect(avgMs).toBeLessThan(0.1);
  });
});
