import { describe, it, expect } from 'vitest';
import {
  AchievementCategorySchema,
  AchievementDefinitionSchema,
  AchievementEvaluator,
  AchievementRaritySchema,
  RARITY_OUTLINE_TOKENS,
  buildUnlockIdempotencyKey,
  compareRarity,
  computeTrackProgress,
  evaluateAchievementProgress,
  getUpNextMilestones,
  inferAchievementRarity,
  redactCoordinateFields,
  resolveRarityOutline,
  type AchievementDefinition,
} from '../index';

const PATCHWORK_SAMPLE_DEFS: AchievementDefinition[] = [
  {
    id: 'patchwork:first_verified',
    appId: 'patchwork',
    name: 'First Verified',
    description: 'Complete 1 verified report.',
    category: 'civic',
    points: 50,
    rarity: 'standard',
    trackId: 'verified_reports',
    trackLabel: 'Verified Reports',
    trackOrder: 1,
    serverVerifiedOnly: true,
    criteria: {
      type: 'cumulative',
      metric: 'verified_reports',
      operator: 'gte',
      targetValue: 1,
    },
  },
  {
    id: 'patchwork:field_surveyor',
    appId: 'patchwork',
    name: 'Field Surveyor',
    description: 'Complete 5 verified reports.',
    category: 'civic',
    points: 150,
    rarity: 'uncommon',
    trackId: 'verified_reports',
    trackLabel: 'Verified Reports',
    trackOrder: 2,
    serverVerifiedOnly: true,
    criteria: {
      type: 'cumulative',
      metric: 'verified_reports',
      operator: 'gte',
      targetValue: 5,
    },
  },
  {
    id: 'patchwork:corroborator',
    appId: 'patchwork',
    name: 'Corroborator',
    description: 'Corroborate 3 nodes.',
    category: 'community',
    points: 120,
    rarity: 'rare',
    trackId: 'corroborations',
    trackLabel: 'Corroborations',
    trackOrder: 1,
    serverVerifiedOnly: true,
    criteria: {
      type: 'cumulative',
      metric: 'corroborations',
      operator: 'gte',
      targetValue: 3,
    },
  },
];

describe('rarity tokens & schema extensions', () => {
  it('supports canonical 5-tier rarity and civic/community categories', () => {
    for (const rarity of ['standard', 'uncommon', 'rare', 'epic', 'legendary']) {
      expect(AchievementRaritySchema.parse(rarity)).toBe(rarity);
      expect(RARITY_OUTLINE_TOKENS[rarity as keyof typeof RARITY_OUTLINE_TOKENS]).toBeDefined();
    }
    for (const cat of ['civic', 'exploration', 'community', 'milestone']) {
      expect(AchievementCategorySchema.parse(cat)).toBe(cat);
    }
    for (const def of PATCHWORK_SAMPLE_DEFS) {
      expect(AchievementDefinitionSchema.parse(def)).toEqual(def);
    }
  });

  it('infers rarity from points and resolves theme overrides cleanly', () => {
    expect(inferAchievementRarity(10)).toBe('standard');
    expect(inferAchievementRarity(50)).toBe('uncommon');
    expect(inferAchievementRarity(150)).toBe('rare');
    expect(inferAchievementRarity(250)).toBe('epic');
    expect(inferAchievementRarity(500)).toBe('legendary');
    expect(compareRarity('standard', 'legendary')).toBeLessThan(0);

    const custom = resolveRarityOutline('uncommon', {
      uncommon: { borderColor: '#00FFFF', label: 'VERIFIED' },
    });
    expect(custom.borderColor).toBe('#00FFFF');
    expect(custom.label).toBe('VERIFIED');
    expect(custom.rank).toBe(1);
    expect(custom.rarity).toBe('uncommon');
  });
});

describe('track progress, up next milestones, and evaluator integration', () => {
  it('computes segmented progress and selects up-next milestones', () => {
    const tracks = computeTrackProgress(PATCHWORK_SAMPLE_DEFS, {
      unlockedIds: ['patchwork:first_verified'],
      metrics: { 'patchwork::verified_reports': 3, 'patchwork::corroborations': 2 },
    });

    const verifiedTrack = tracks.find((t) => t.trackId === 'verified_reports')!;
    expect(verifiedTrack.completedCount).toBe(1);
    expect(verifiedTrack.totalCount).toBe(2);
    expect(verifiedTrack.progressRatio).toBe(0.5);
    expect(verifiedTrack.steps[0].status).toBe('unlocked');
    expect(verifiedTrack.steps[1].status).toBe('up_next');
    expect(verifiedTrack.steps[1].progressRatio).toBeCloseTo(0.6);

    const upNext = getUpNextMilestones(tracks);
    expect(upNext[0].definition.id).toBe('patchwork:corroborator');
    expect(upNext[1].definition.id).toBe('patchwork:field_surveyor');
  });

  it('propagates rarity/track metadata from AchievementEvaluator and updates live tracks', () => {
    const evaluator = new AchievementEvaluator(PATCHWORK_SAMPLE_DEFS);
    const unlocks = evaluator.recordTelemetry({
      appId: 'patchwork',
      metric: 'verified_reports',
      value: 1,
      timestamp: 1_700_000_000_000,
    });

    expect(unlocks).toHaveLength(1);
    expect(unlocks[0].rarity).toBe('standard');
    expect(unlocks[0].trackId).toBe('verified_reports');
    expect(unlocks[0].trackOrder).toBe(1);

    const upNext = evaluator.getUpNextMilestones(1);
    expect(upNext).toHaveLength(1);
    expect(upNext[0].definition.id).toBe('patchwork:field_surveyor');
    expect(upNext[0].progressRatio).toBeCloseTo(0.2);
  });

  it('evaluates compound criteria progress safely', () => {
    const compound: AchievementDefinition = {
      id: 'patchwork:combo',
      appId: 'patchwork',
      name: 'Combo',
      description: 'Compound test',
      category: 'milestone',
      points: 200,
      criteria: {
        type: 'all',
        rules: [
          { type: 'cumulative', metric: 'verified_reports', operator: 'gte', targetValue: 4 },
          { type: 'cumulative', metric: 'corroborations', operator: 'gte', targetValue: 2 },
        ],
      },
    };
    const estimate = evaluateAchievementProgress(compound, {
      unlockedIds: [],
      metrics: { 'patchwork::verified_reports': 2, 'patchwork::corroborations': 2 },
    });
    expect(estimate.isComplete).toBe(false);
    expect(estimate.ratio).toBeCloseTo(0.75);
  });

  it('does not borrow another app metric counter when appId has no data', () => {
    const tracks = computeTrackProgress(PATCHWORK_SAMPLE_DEFS, {
      unlockedIds: [],
      metrics: { 'other_app::verified_reports': 10 },
    });
    const verifiedTrack = tracks.find((t) => t.trackId === 'verified_reports')!;
    expect(verifiedTrack.steps[0].currentValue).toBe(0);
    expect(verifiedTrack.steps[0].progressRatio).toBe(0);
  });

  it('keeps single-event threshold progress separate from cumulative totals', () => {
    const singleRun: AchievementDefinition = {
      id: 'patchwork:single_run_ten',
      appId: 'patchwork',
      name: 'Single Run Ten',
      description: 'Score at least 10 in one attempt.',
      category: 'milestone',
      points: 100,
      criteria: {
        type: 'threshold',
        metric: 'run_score',
        operator: 'gte',
        targetValue: 10,
        scope: 'event',
      },
    };
    const withoutEvent = evaluateAchievementProgress(singleRun, {
      unlockedIds: [],
      metrics: { 'patchwork::run_score': 12 },
    });
    expect(withoutEvent.isComplete).toBe(false);
    expect(withoutEvent.ratio).toBe(0);

    const withEvent = evaluateAchievementProgress(singleRun, {
      unlockedIds: [],
      metrics: { 'patchwork::run_score': 12 },
      eventMetrics: { 'patchwork::run_score': 6 },
    });
    expect(withEvent.isComplete).toBe(false);
    expect(withEvent.ratio).toBeCloseTo(0.6);
  });

  it('counts met cumulative lte bounds at zero/negative and avoids eq overshoot', () => {
    const zeroPenalty: AchievementDefinition = {
      id: 'patchwork:clean_record',
      appId: 'patchwork',
      name: 'Clean Record',
      description: 'Zero penalties and four reports.',
      category: 'civic',
      points: 100,
      criteria: {
        type: 'all',
        rules: [
          { type: 'cumulative', metric: 'penalties', operator: 'lte', targetValue: 0 },
          { type: 'cumulative', metric: 'verified_reports', operator: 'gte', targetValue: 4 },
        ],
      },
    };
    const lteEst = evaluateAchievementProgress(zeroPenalty, {
      unlockedIds: [],
      metrics: { 'patchwork::penalties': 0, 'patchwork::verified_reports': 2 },
    });
    expect(lteEst.ratio).toBeCloseTo(0.75);

    const exactFive: AchievementDefinition = {
      id: 'patchwork:exact_five',
      appId: 'patchwork',
      name: 'Exact Five',
      description: 'Reach exactly 5.',
      category: 'milestone',
      points: 75,
      criteria: { type: 'cumulative', metric: 'score', operator: 'eq', targetValue: 5 },
    };
    const overshot = evaluateAchievementProgress(exactFive, {
      unlockedIds: [],
      metrics: { 'patchwork::score': 6 },
    });
    expect(overshot.isComplete).toBe(false);
    expect(overshot.ratio).toBe(0);

    const approaching = evaluateAchievementProgress(exactFive, {
      unlockedIds: [],
      metrics: { 'patchwork::score': 4 },
    });
    expect(approaching.ratio).toBeCloseTo(0.8);
  });

  it('preserves measured cumulative lte value on unlocked tracks and real any-branch target at zero', () => {
    const underTen: AchievementDefinition = {
      id: 'patchwork:speed_audit',
      appId: 'patchwork',
      name: 'Speed Audit',
      description: 'Finish in at most 10 minutes.',
      category: 'speed',
      points: 100,
      trackId: 'speed_track',
      trackOrder: 1,
      criteria: {
        type: 'cumulative',
        metric: 'audit_minutes',
        operator: 'lte',
        targetValue: 10,
      },
    };
    const evaluator = new AchievementEvaluator([underTen]);
    evaluator.recordTelemetry({
      appId: 'patchwork',
      metric: 'audit_minutes',
      value: 2,
      timestamp: 1_700_000_000_000,
    });
    const tracks = evaluator.getTrackProgress();
    expect(tracks[0].steps[0].status).toBe('unlocked');
    expect(tracks[0].steps[0].progressRatio).toBe(1);
    expect(tracks[0].steps[0].currentValue).toBe(2);
    expect(tracks[0].steps[0].targetValue).toBe(10);

    const eitherOr: AchievementDefinition = {
      id: 'patchwork:either_or',
      appId: 'patchwork',
      name: 'Either Or',
      description: 'Reach 5 reports or 10 corroborations.',
      category: 'milestone',
      points: 100,
      criteria: {
        type: 'any',
        rules: [
          { type: 'cumulative', metric: 'verified_reports', operator: 'gte', targetValue: 5 },
          { type: 'cumulative', metric: 'corroborations', operator: 'gte', targetValue: 10 },
        ],
      },
    };
    const untouched = evaluateAchievementProgress(eitherOr, {
      unlockedIds: [],
      metrics: {},
    });
    expect(untouched.currentValue).toBe(0);
    expect(untouched.targetValue).toBe(5);
    expect(untouched.ratio).toBe(0);
  });

  it('uses target fallback when unlocked event lte lacks eventMetrics and preserves explicit zero', () => {
    const eventLimit: AchievementDefinition = {
      id: 'patchwork:quick_finish',
      appId: 'patchwork',
      name: 'Quick Finish',
      description: 'Finish a single run in 10 seconds or less.',
      category: 'speed',
      points: 100,
      trackId: 'quick_track',
      trackOrder: 1,
      criteria: {
        type: 'threshold',
        metric: 'clear_seconds',
        operator: 'lte',
        targetValue: 10,
        scope: 'event',
      },
    };
    const evaluator = new AchievementEvaluator([eventLimit]);
    evaluator.recordTelemetry({
      appId: 'patchwork',
      metric: 'clear_seconds',
      value: 8,
      timestamp: 1_700_000_000_000,
    });
    const tracks = evaluator.getTrackProgress();
    expect(tracks[0].steps[0].status).toBe('unlocked');
    expect(tracks[0].steps[0].currentValue).toBe(10);
    expect(tracks[0].steps[0].targetValue).toBe(10);

    const explicitZero = evaluateAchievementProgress(eventLimit, {
      unlockedIds: ['patchwork:quick_finish'],
      metrics: {},
      eventMetrics: { 'patchwork::clear_seconds': 0 },
    });
    expect(explicitZero.currentValue).toBe(0);
    expect(explicitZero.targetValue).toBe(10);
    expect(explicitZero.ratio).toBe(1);
    expect(explicitZero.isComplete).toBe(true);
  });
});

describe('idempotency keys and coordinate redaction', () => {
  it('builds deterministic unlock idempotency keys', () => {
    expect(buildUnlockIdempotencyKey('patchwork:first_verified', 'user-1', 'node-9')).toBe(
      'ach:patchwork:first_verified:user-1:node-9'
    );
    expect(buildUnlockIdempotencyKey('patchwork:first_verified', 'user-1')).toBe(
      'ach:patchwork:first_verified:user-1'
    );
  });

  it('strips raw coordinate fields recursively while preserving H3 cells', () => {
    const redacted = redactCoordinateFields({
      h3_res8: '8828308281fffff',
      latitude: 39.1031,
      longitude: -84.512,
      nested: {
        lat: 39.1,
        long: -84.5,
        node_ref: 'anon-abc',
        coords: [39.1, -84.5],
      },
    });
    expect(redacted).toEqual({
      h3_res8: '8828308281fffff',
      nested: { node_ref: 'anon-abc' },
    });
  });
});
