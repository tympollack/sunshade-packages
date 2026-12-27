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
