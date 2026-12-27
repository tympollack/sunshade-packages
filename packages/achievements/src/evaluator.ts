import {
  AchievementDefinition,
  AchievementTelemetryEvent,
  AchievementUnlockEvent,
  TrackerState,
} from './schemas';
import {
  APP_METRIC_SEP,
  CompiledCriteria,
  CompiledDefinition,
  compareValue,
  compileCriteria,
  getEventMetricValue,
  scopedKey,
} from './compiler';
import {
  AchievementProgressSnapshot,
  AchievementTrackProgress,
  AchievementTrackStep,
  computeTrackProgress,
  getUpNextMilestones as selectUpNextMilestones,
} from './tracks';

const EMPTY_UNLOCKS: readonly AchievementUnlockEvent[] = Object.freeze([]);

/**
 * Deterministic, front-end-agnostic in-memory progression evaluator.
 * Scopes definitions and cumulative counters by `appId` and compiles
 * per-definition streak occurrences to avoid shared mutable state.
 */
export class AchievementEvaluator {
  private readonly definitionsById = new Map<string, AchievementDefinition>();
  private readonly definitionsByAppMetric = new Map<string, CompiledDefinition[]>();
  private readonly registeredAppIds: string[] = [];
  private readonly registeredAppIdSet = new Set<string>();
  private readonly cumulativeMetrics = new Map<string, number>();
  private readonly streaks = new Map<string, number>();
  private readonly unlockedIds = new Set<string>();
  private readonly lastEvaluatedGen = new Map<string, number>();
  private evalGeneration = 0;
  private stateVersion = 0;
  private updatedAt = 0;

  constructor(definitions: readonly AchievementDefinition[]) {
    for (let i = 0; i < definitions.length; i++) {
      this.registerDefinition(definitions[i]);
    }
  }

  private registerDefinition(definition: AchievementDefinition): void {
    this.definitionsById.set(definition.id, definition);
    if (!this.registeredAppIdSet.has(definition.appId)) {
      this.registeredAppIdSet.add(definition.appId);
      this.registeredAppIds.push(definition.appId);
    }

    const metrics = new Set<string>();
    const streakCounter = { next: 0 };
    const compiled = compileCriteria(
      definition.criteria,
      definition.id,
      metrics,
      streakCounter
    );
    const entry: CompiledDefinition = { definition, compiled };

    metrics.forEach((metric) => {
      const key = scopedKey(definition.appId, metric);
      let bucket = this.definitionsByAppMetric.get(key);
      if (!bucket) {
        bucket = [];
        this.definitionsByAppMetric.set(key, bucket);
      }
      bucket.push(entry);
    });
  }

  recordTelemetry(
    event: AchievementTelemetryEvent
  ): readonly AchievementUnlockEvent[] {
    const gen = ++this.evalGeneration;
    this.updatedAt = event.timestamp;

    const targetAppIds = this.resolveTargetAppIds(event.appId);
    if (targetAppIds.length === 0) {
      return EMPTY_UNLOCKS;
    }

    let stateChanged = false;
    const extra = event.metrics;

    // 1. Update app-scoped cumulative accumulators
    for (let a = 0; a < targetAppIds.length; a++) {
      const appId = targetAppIds[a];
      const primaryKey = scopedKey(appId, event.metric);
      const primaryPrev = this.cumulativeMetrics.get(primaryKey) ?? 0;
      const primaryNext = primaryPrev + event.value;
      if (primaryNext !== primaryPrev) {
        this.cumulativeMetrics.set(primaryKey, primaryNext);
        stateChanged = true;
      }

      if (extra !== undefined) {
        for (const key in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, key)) {
            const metricKey = scopedKey(appId, key);
            const prev = this.cumulativeMetrics.get(metricKey) ?? 0;
            const next = prev + extra[key];
            if (next !== prev) {
              this.cumulativeMetrics.set(metricKey, next);
              stateChanged = true;
            }
          }
        }
      }
    }

    // 2. Evaluate candidate definitions scoped to target app(s)
    let unlocks: AchievementUnlockEvent[] | null = null;
    for (let a = 0; a < targetAppIds.length; a++) {
      const appId = targetAppIds[a];
      const evalPrimary = this.evaluateBucket(
        appId,
        event.metric,
        event,
        gen,
        unlocks
      );
      unlocks = evalPrimary.unlocks;
      if (evalPrimary.stateChanged) stateChanged = true;

      if (extra !== undefined) {
        for (const key in extra) {
          if (
            Object.prototype.hasOwnProperty.call(extra, key) &&
            key !== event.metric
          ) {
            const evalExtra = this.evaluateBucket(appId, key, event, gen, unlocks);
            unlocks = evalExtra.unlocks;
            if (evalExtra.stateChanged) stateChanged = true;
          }
        }
      }
    }

    if (stateChanged || unlocks !== null) {
      this.stateVersion += 1;
    }

    return unlocks ?? EMPTY_UNLOCKS;
  }

  private resolveTargetAppIds(eventAppId?: string): readonly string[] {
    if (eventAppId !== undefined) {
      return this.registeredAppIdSet.has(eventAppId) ? [eventAppId] : [];
    }
    return this.registeredAppIds;
  }

  private evaluateBucket(
    appId: string,
    metric: string,
    event: AchievementTelemetryEvent,
    gen: number,
    unlocks: AchievementUnlockEvent[] | null
  ): { unlocks: AchievementUnlockEvent[] | null; stateChanged: boolean } {
    const bucket = this.definitionsByAppMetric.get(scopedKey(appId, metric));
    if (bucket === undefined) {
      return { unlocks, stateChanged: false };
    }

    let stateChanged = false;
    for (let i = 0; i < bucket.length; i++) {
      const entry = bucket[i];
      const def = entry.definition;
      if (this.unlockedIds.has(def.id)) {
        continue;
      }
      if (this.lastEvaluatedGen.get(def.id) === gen) {
        continue;
      }
      this.lastEvaluatedGen.set(def.id, gen);

      const outcome = this.evaluateCriteria(entry.compiled, appId, event);
      if (outcome.streakChanged) {
        stateChanged = true;
      }

      if (outcome.matched) {
        this.unlockedIds.add(def.id);
        stateChanged = true;
        if (unlocks === null) {
          unlocks = [];
        }
        const unlock: AchievementUnlockEvent = {
          achievementId: def.id,
          appId: def.appId,
          name: def.name,
          description: def.description,
          category: def.category,
          points: def.points,
          unlockedAt: new Date(event.timestamp).toISOString(),
        };
        if (def.iconAsset !== undefined) {
          unlock.iconAsset = def.iconAsset;
        }
        if (def.rarity !== undefined) {
          unlock.rarity = def.rarity;
        }
        if (def.trackId !== undefined) {
          unlock.trackId = def.trackId;
        }
        if (def.trackOrder !== undefined) {
          unlock.trackOrder = def.trackOrder;
        }
        if (event.context !== undefined) {
          unlock.context = event.context;
        }
        unlocks.push(unlock);
      }
    }

    return { unlocks, stateChanged };
  }

  private evaluateCriteria(
    criteria: CompiledCriteria,
    appId: string,
    event: AchievementTelemetryEvent
  ): { matched: boolean; streakChanged: boolean } {
    switch (criteria.type) {
      case 'threshold': {
        if (criteria.scope === 'cumulative') {
          const total =
            this.cumulativeMetrics.get(scopedKey(appId, criteria.metric)) ?? 0;
          return {
            matched: compareValue(total, criteria.operator, criteria.targetValue),
            streakChanged: false,
          };
        }
        const current = getEventMetricValue(event, criteria.metric);
        if (current === undefined) {
          return { matched: false, streakChanged: false };
        }
        return {
          matched: compareValue(current, criteria.operator, criteria.targetValue),
          streakChanged: false,
        };
      }
      case 'cumulative': {
        const total =
          this.cumulativeMetrics.get(scopedKey(appId, criteria.metric)) ?? 0;
        return {
          matched: compareValue(total, criteria.operator, criteria.targetValue),
          streakChanged: false,
        };
      }
      case 'streak': {
        const currentVal = getEventMetricValue(event, criteria.metric);
        let streakCount = this.streaks.get(criteria.streakKey) ?? 0;
        let streakChanged = false;
        if (currentVal !== undefined) {
          if (compareValue(currentVal, criteria.operator, criteria.targetValue)) {
            streakCount += 1;
            this.streaks.set(criteria.streakKey, streakCount);
            streakChanged = true;
          } else if (criteria.resetOnFail && streakCount !== 0) {
            streakCount = 0;
            this.streaks.set(criteria.streakKey, 0);
            streakChanged = true;
          }
        }
        return { matched: streakCount >= criteria.streakCount, streakChanged };
      }
      case 'all': {
        let allMet = true;
        let streakChanged = false;
        for (let i = 0; i < criteria.rules.length; i++) {
          const res = this.evaluateCriteria(criteria.rules[i], appId, event);
          if (res.streakChanged) streakChanged = true;
          if (!res.matched) allMet = false;
        }
        return { matched: allMet, streakChanged };
      }
      case 'any': {
        let anyMet = false;
        let streakChanged = false;
        for (let i = 0; i < criteria.rules.length; i++) {
          const res = this.evaluateCriteria(criteria.rules[i], appId, event);
          if (res.streakChanged) streakChanged = true;
          if (res.matched) anyMet = true;
        }
        return { matched: anyMet, streakChanged };
      }
    }
  }

  getStateVersion(): number {
    return this.stateVersion;
  }

  isUnlocked(achievementId: string): boolean {
    return this.unlockedIds.has(achievementId);
  }

  getUnlockedIds(): string[] {
    return Array.from(this.unlockedIds);
  }

  getDefinitions(): AchievementDefinition[] {
    return Array.from(this.definitionsById.values());
  }

  toProgressSnapshot(): AchievementProgressSnapshot {
    const metrics: Record<string, number> = {};
    this.cumulativeMetrics.forEach((value, key) => {
      metrics[key] = value;
    });
    const streaks: Record<string, number> = {};
    this.streaks.forEach((value, key) => {
      streaks[key] = value;
    });
    return {
      unlockedIds: new Set(this.unlockedIds),
      metrics,
      streaks,
    };
  }

  getTrackProgress(): AchievementTrackProgress[] {
    return computeTrackProgress(
      this.getDefinitions(),
      this.toProgressSnapshot()
    );
  }

  getUpNextMilestones(limit?: number): AchievementTrackStep[] {
    return selectUpNextMilestones(this.getTrackProgress(), limit);
  }

  getMetricValue(metric: string, appId?: string): number {
    if (appId !== undefined) {
      return this.cumulativeMetrics.get(scopedKey(appId, metric)) ?? 0;
    }
    if (this.registeredAppIds.length === 1) {
      return (
        this.cumulativeMetrics.get(scopedKey(this.registeredAppIds[0], metric)) ?? 0
      );
    }
    return this.cumulativeMetrics.get(metric) ?? 0;
  }

  exportState(pendingUnlocks: AchievementUnlockEvent[] = []): TrackerState {
    const metrics: Record<string, number> = {};
    this.cumulativeMetrics.forEach((value, key) => {
      metrics[key] = value;
    });
    const streaks: Record<string, number> = {};
    this.streaks.forEach((value, key) => {
      streaks[key] = value;
    });
    return {
      unlockedIds: Array.from(this.unlockedIds),
      metrics,
      streaks,
      pendingUnlocks: pendingUnlocks.slice(),
      updatedAt: this.updatedAt,
    };
  }

  hydrateState(state: TrackerState): void {
    this.unlockedIds.clear();
    for (let i = 0; i < state.unlockedIds.length; i++) {
      this.unlockedIds.add(state.unlockedIds[i]);
    }
    this.cumulativeMetrics.clear();
    const singleApp =
      this.registeredAppIds.length === 1 ? this.registeredAppIds[0] : null;
    for (const key of Object.keys(state.metrics)) {
      const normalizedKey =
        singleApp !== null && !key.includes(APP_METRIC_SEP)
          ? scopedKey(singleApp, key)
          : key;
      this.cumulativeMetrics.set(normalizedKey, state.metrics[key]);
    }
    this.streaks.clear();
    for (const key of Object.keys(state.streaks)) {
      this.streaks.set(key, state.streaks[key]);
    }
    this.updatedAt = state.updatedAt;
    this.stateVersion += 1;
  }

  reset(): void {
    this.cumulativeMetrics.clear();
    this.streaks.clear();
    this.unlockedIds.clear();
    this.lastEvaluatedGen.clear();
    this.evalGeneration = 0;
    this.updatedAt = 0;
    this.stateVersion += 1;
  }
}
