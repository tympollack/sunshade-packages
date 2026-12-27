import {
  AchievementRarity,
  compareRarity,
  resolveAchievementRarity,
} from './rarity';
import type { AchievementCriteria, AchievementDefinition } from './schemas';
import { scopedKey } from './compiler';

export type TrackStepStatus = 'unlocked' | 'up_next' | 'locked';

export interface AchievementProgressSnapshot {
  unlockedIds: ReadonlySet<string> | readonly string[];
  metrics: Readonly<Record<string, number>>;
  eventMetrics?: Readonly<Record<string, number>>;
  streaks?: Readonly<Record<string, number>>;
}

export interface AchievementProgressEstimate {
  currentValue: number;
  targetValue: number;
  ratio: number;
  isComplete: boolean;
}

export interface AchievementTrackStep {
  definition: AchievementDefinition;
  rarity: AchievementRarity;
  stepIndex: number;
  totalSteps: number;
  status: TrackStepStatus;
  currentValue: number;
  targetValue: number;
  progressRatio: number;
}

export interface AchievementTrackProgress {
  trackId: string;
  trackLabel: string;
  completedCount: number;
  totalCount: number;
  progressRatio: number;
  steps: AchievementTrackStep[];
  upNextStep: AchievementTrackStep | null;
}

function toUnlockedSet(
  unlockedIds: ReadonlySet<string> | readonly string[]
): ReadonlySet<string> {
  return unlockedIds instanceof Set ? unlockedIds : new Set(unlockedIds);
}

function readMetric(
  metrics: Readonly<Record<string, number>>,
  appId: string,
  metric: string
): number | undefined {
  const scoped = scopedKey(appId, metric);
  if (Object.prototype.hasOwnProperty.call(metrics, scoped)) {
    return metrics[scoped];
  }
  if (Object.prototype.hasOwnProperty.call(metrics, metric)) {
    return metrics[metric];
  }
  return undefined;
}

function readMaxStreak(
  streaks: Readonly<Record<string, number>> | undefined,
  definitionId: string,
  occurrenceIndex: number
): number {
  if (!streaks) return 0;
  const exactKey = `${definitionId}#s${occurrenceIndex}`;
  if (Object.prototype.hasOwnProperty.call(streaks, exactKey)) {
    return streaks[exactKey];
  }
  if (Object.prototype.hasOwnProperty.call(streaks, definitionId)) {
    return streaks[definitionId];
  }
  return 0;
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function estimateNumericTarget(
  current: number,
  operator: 'eq' | 'gte' | 'lte',
  target: number
): AchievementProgressEstimate {
  if (operator === 'lte') {
    const isComplete = current <= target;
    const ratio = isComplete
      ? 1
      : current > 0 && target > 0
        ? clampRatio(target / current)
        : 0;
    return { currentValue: current, targetValue: target, ratio, isComplete };
  }
  if (operator === 'eq') {
    const isComplete = current === target;
    if (isComplete) {
      return { currentValue: current, targetValue: target, ratio: 1, isComplete: true };
    }
    // Overshooting an exact target must not report 100% progress.
    if (current > target || target <= 0 || current <= 0) {
      return { currentValue: current, targetValue: target, ratio: 0, isComplete: false };
    }
    return {
      currentValue: current,
      targetValue: target,
      ratio: Math.min(clampRatio(current / target), 0.999999),
      isComplete: false,
    };
  }
  const isComplete = current >= target;
  const ratio = target > 0 ? clampRatio(current / target) : isComplete ? 1 : 0;
  return { currentValue: current, targetValue: target, ratio, isComplete };
}

function estimateCriteria(
  criteria: AchievementCriteria,
  definition: AchievementDefinition,
  snapshot: AchievementProgressSnapshot,
  streakCounter: { next: number }
): AchievementProgressEstimate {
  switch (criteria.type) {
    case 'threshold': {
      if (criteria.scope === 'cumulative') {
        const current = readMetric(snapshot.metrics, definition.appId, criteria.metric) ?? 0;
        return estimateNumericTarget(current, criteria.operator, criteria.targetValue);
      }
      // Single-event threshold: never substitute cumulative counters.
      const eventVal = snapshot.eventMetrics
        ? readMetric(snapshot.eventMetrics, definition.appId, criteria.metric)
        : undefined;
      if (eventVal === undefined) {
        return { currentValue: 0, targetValue: criteria.targetValue, ratio: 0, isComplete: false };
      }
      return estimateNumericTarget(eventVal, criteria.operator, criteria.targetValue);
    }
    case 'cumulative': {
      const current = readMetric(snapshot.metrics, definition.appId, criteria.metric) ?? 0;
      return estimateNumericTarget(current, criteria.operator, criteria.targetValue);
    }
    case 'streak': {
      const occurrence = streakCounter.next++;
      const current = readMaxStreak(snapshot.streaks, definition.id, occurrence);
      const target = criteria.streakCount;
      const isComplete = current >= target;
      return {
        currentValue: current,
        targetValue: target,
        ratio: target > 0 ? clampRatio(current / target) : isComplete ? 1 : 0,
        isComplete,
      };
    }
    case 'all': {
      const parts = criteria.rules.map((rule) =>
        estimateCriteria(rule, definition, snapshot, streakCounter)
      );
      const completed = parts.filter((part) => part.isComplete).length;
      const avgRatio =
        parts.length === 0
          ? 0
          : parts.reduce((sum, part) => sum + part.ratio, 0) / parts.length;
      return {
        currentValue: completed,
        targetValue: parts.length,
        ratio: clampRatio(avgRatio),
        isComplete: parts.length > 0 && completed === parts.length,
      };
    }
    case 'any': {
      const parts = criteria.rules.map((rule) =>
        estimateCriteria(rule, definition, snapshot, streakCounter)
      );
      let best: AchievementProgressEstimate | undefined;
      for (const part of parts) {
        if (!best || part.ratio > best.ratio || (part.isComplete && !best.isComplete)) {
          best = part;
        }
      }
      return best ?? {
        currentValue: 0,
        targetValue: 1,
        ratio: 0,
        isComplete: false,
      };
    }
  }
}

/**
 * Estimates completion progress for a single achievement definition against a
 * read-only snapshot of unlocked IDs, cumulative metrics, and streak counters.
 */
export function evaluateAchievementProgress(
  definition: AchievementDefinition,
  snapshot: AchievementProgressSnapshot
): AchievementProgressEstimate {
  const unlocked = toUnlockedSet(snapshot.unlockedIds);
  const estimate = estimateCriteria(definition.criteria, definition, snapshot, {
    next: 0,
  });
  if (unlocked.has(definition.id)) {
    const criteria = definition.criteria;
    const isCumulativeUpperBound =
      (criteria.type === 'cumulative' ||
        (criteria.type === 'threshold' && criteria.scope === 'cumulative')) &&
      criteria.operator === 'lte';
    const hasEventUpperBoundMeasurement =
      criteria.type === 'threshold' &&
      (criteria.scope ?? 'event') === 'event' &&
      criteria.operator === 'lte' &&
      snapshot.eventMetrics !== undefined &&
      readMetric(snapshot.eventMetrics, definition.appId, criteria.metric) !== undefined;
    return {
      currentValue:
        isCumulativeUpperBound || hasEventUpperBoundMeasurement
          ? estimate.currentValue
          : Math.max(estimate.currentValue, estimate.targetValue),
      targetValue: estimate.targetValue,
      ratio: 1,
      isComplete: true,
    };
  }
  return estimate;
}

function defaultTrackLabel(trackId: string): string {
  return trackId
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function compareTrackDefinitions(
  a: AchievementDefinition,
  b: AchievementDefinition
): number {
  const orderA = a.trackOrder ?? Number.MAX_SAFE_INTEGER;
  const orderB = b.trackOrder ?? Number.MAX_SAFE_INTEGER;
  if (orderA !== orderB) return orderA - orderB;

  const rarityDiff = compareRarity(
    resolveAchievementRarity(a),
    resolveAchievementRarity(b)
  );
  if (rarityDiff !== 0) return rarityDiff;

  if (a.points !== b.points) return a.points - b.points;
  return a.id.localeCompare(b.id);
}

/**
 * Groups achievement definitions by `trackId` (or falls back to `category` when
 * omitted only for callers that pass definitions without `trackId` — by default
 * definitions lacking `trackId` are skipped so standalone badges never pollute tracks).
 */
export function computeTrackProgress(
  definitions: readonly AchievementDefinition[],
  snapshot: AchievementProgressSnapshot
): AchievementTrackProgress[] {
  const unlocked = toUnlockedSet(snapshot.unlockedIds);
  const groups = new Map<string, AchievementDefinition[]>();

  for (const def of definitions) {
    const trackId = def.trackId?.trim();
    if (!trackId) continue;
    let bucket = groups.get(trackId);
    if (!bucket) {
      bucket = [];
      groups.set(trackId, bucket);
    }
    bucket.push(def);
  }

  const tracks: AchievementTrackProgress[] = [];

  for (const [trackId, trackDefs] of groups.entries()) {
    const sorted = trackDefs.slice().sort(compareTrackDefinitions);
    const totalCount = sorted.length;
    let completedCount = 0;
    let assignedUpNext = false;
    let upNextStep: AchievementTrackStep | null = null;
    const trackLabel =
      sorted.find((d) => d.trackLabel?.trim())?.trackLabel?.trim() ??
      defaultTrackLabel(trackId);

    const steps: AchievementTrackStep[] = sorted.map((def, idx) => {
      const estimate = evaluateAchievementProgress(def, {
        ...snapshot,
        unlockedIds: unlocked,
      });
      const isUnlocked = unlocked.has(def.id);
      let status: TrackStepStatus;
      if (isUnlocked) {
        status = 'unlocked';
        completedCount += 1;
      } else if (!assignedUpNext) {
        status = 'up_next';
        assignedUpNext = true;
      } else {
        status = 'locked';
      }

      const step: AchievementTrackStep = {
        definition: def,
        rarity: resolveAchievementRarity(def),
        stepIndex: idx,
        totalSteps: totalCount,
        status,
        currentValue: estimate.currentValue,
        targetValue: estimate.targetValue,
        progressRatio: isUnlocked ? 1 : estimate.ratio,
      };
      if (status === 'up_next') {
        upNextStep = step;
      }
      return step;
    });

    tracks.push({
      trackId,
      trackLabel,
      completedCount,
      totalCount,
      progressRatio: totalCount === 0 ? 0 : completedCount / totalCount,
      steps,
      upNextStep,
    });
  }

  return tracks;
}

/**
 * Selects the next locked milestone from each incomplete track, ordered by
 * highest completion ratio first so near-unlock badges surface prominently.
 */
export function getUpNextMilestones(
  tracks: readonly AchievementTrackProgress[],
  limit?: number
): AchievementTrackStep[] {
  const candidates = tracks
    .map((track) => track.upNextStep)
    .filter((step): step is AchievementTrackStep => step !== null)
    .sort((a, b) => {
      if (b.progressRatio !== a.progressRatio) {
        return b.progressRatio - a.progressRatio;
      }
      return compareRarity(a.rarity, b.rarity);
    });

  if (limit !== undefined && limit >= 0) {
    return candidates.slice(0, limit);
  }
  return candidates;
}

/**
 * Generates a deterministic idempotency key for achievement unlock emissions:
 * `ach:<achievementId>:<subjectRef>[:<eventRef>]`.
 */
export function buildUnlockIdempotencyKey(
  achievementId: string,
  subjectRef: string,
  eventRef?: string
): string {
  const base = `ach:${achievementId.trim()}:${subjectRef.trim()}`;
  const cleanEventRef = eventRef?.trim();
  return cleanEventRef ? `${base}:${cleanEventRef}` : base;
}

/**
 * Raw coordinate field names commonly rejected by privacy-preserving civic and
 * location-based apps when emitting achievement telemetry/unlock contexts.
 */
export const COORDINATE_CONTEXT_KEYS: readonly string[] = Object.freeze([
  'lat',
  'lng',
  'lon',
  'long',
  'latitude',
  'longitude',
  'gps_lat',
  'gps_lng',
  'captured_lat',
  'captured_lng',
  'snapped_lat',
  'snapped_lng',
  'coords',
  'coordinates',
]);

const COORDINATE_KEY_SET = new Set<string>(
  COORDINATE_CONTEXT_KEYS.map((key) => key.toLowerCase())
);

/**
 * Returns a shallow-cleaned copy of `context` with raw coordinate keys stripped
 * recursively from nested plain objects so apps can enforce zero-GPS leakage
 * before emitting achievement unlocks to Hub.
 */
export function redactCoordinateFields(
  context: Readonly<Record<string, unknown>>,
  extraDeniedKeys?: readonly string[]
): Record<string, unknown> {
  const denied =
    extraDeniedKeys && extraDeniedKeys.length > 0
      ? new Set([...COORDINATE_KEY_SET, ...extraDeniedKeys.map((k) => k.toLowerCase())])
      : COORDINATE_KEY_SET;

  const sanitizeValue = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(item));
    }
    if (value !== null && typeof value === 'object') {
      const cleaned: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (denied.has(key.toLowerCase())) {
          continue;
        }
        cleaned[key] = sanitizeValue(entry);
      }
      return cleaned;
    }
    return value;
  };

  return sanitizeValue(context) as Record<string, unknown>;
}
