import {
  AchievementCriteria,
  AchievementDefinition,
  AchievementTelemetryEvent,
  AchievementUnlockEvent,
  ComparisonOperator,
  StreakCriteria,
  TrackerState,
} from './schemas';

const EMPTY_UNLOCKS: readonly AchievementUnlockEvent[] = Object.freeze([]);

function compareValue(
  actual: number,
  operator: ComparisonOperator,
  target: number
): boolean {
  switch (operator) {
    case 'eq':
      return actual === target;
    case 'gte':
      return actual >= target;
    case 'lte':
      return actual <= target;
  }
}

function collectMetrics(
  criteria: AchievementCriteria,
  outMetrics: Set<string>,
  streakKeyMap: Map<StreakCriteria, string>,
  defId: string,
  streakCounter: { next: number }
): void {
  switch (criteria.type) {
    case 'threshold':
    case 'cumulative':
      outMetrics.add(criteria.metric);
      break;
    case 'streak': {
      outMetrics.add(criteria.metric);
      const key = `${defId}#s${streakCounter.next++}`;
      streakKeyMap.set(criteria, key);
      break;
    }
    case 'all':
    case 'any':
      for (let i = 0; i < criteria.rules.length; i++) {
        collectMetrics(criteria.rules[i], outMetrics, streakKeyMap, defId, streakCounter);
      }
      break;
  }
}

function getEventMetricValue(
  event: AchievementTelemetryEvent,
  metric: string
): number | undefined {
  if (event.metric === metric) {
    return event.value;
  }
  const extra = event.metrics;
  if (extra !== undefined && Object.prototype.hasOwnProperty.call(extra, metric)) {
    return extra[metric];
  }
  return undefined;
}

/**
 * Deterministic, front-end-agnostic in-memory progression evaluator.
 * Pre-indexes achievement criteria by metric name so steady-state ticks
 * that produce no unlocks return a shared frozen empty array with zero
 * heap allocations.
 */
export class AchievementEvaluator {
  private readonly definitionsById = new Map<string, AchievementDefinition>();
  private readonly definitionsByMetric = new Map<string, AchievementDefinition[]>();
  private readonly streakKeys = new Map<StreakCriteria, string>();
  private readonly cumulativeMetrics = new Map<string, number>();
  private readonly streaks = new Map<string, number>();
  private readonly unlockedIds = new Set<string>();
  private readonly lastEvaluatedGen = new Map<string, number>();
  private evalGeneration = 0;
  private updatedAt = 0;

  constructor(definitions: readonly AchievementDefinition[]) {
    for (let i = 0; i < definitions.length; i++) {
      this.registerDefinition(definitions[i]);
    }
  }

  private registerDefinition(definition: AchievementDefinition): void {
    this.definitionsById.set(definition.id, definition);
    const metrics = new Set<string>();
    const streakCounter = { next: 0 };
    collectMetrics(
      definition.criteria,
      metrics,
      this.streakKeys,
      definition.id,
      streakCounter
    );
    metrics.forEach((metric) => {
      let bucket = this.definitionsByMetric.get(metric);
      if (!bucket) {
        bucket = [];
        this.definitionsByMetric.set(metric, bucket);
      }
      bucket.push(definition);
    });
  }

  recordTelemetry(
    event: AchievementTelemetryEvent
  ): readonly AchievementUnlockEvent[] {
    const gen = ++this.evalGeneration;
    this.updatedAt = event.timestamp;

    // 1. Update cumulative accumulators
    const primaryPrev = this.cumulativeMetrics.get(event.metric) ?? 0;
    this.cumulativeMetrics.set(event.metric, primaryPrev + event.value);

    const extra = event.metrics;
    if (extra !== undefined) {
      for (const key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) {
          const prev = this.cumulativeMetrics.get(key) ?? 0;
          this.cumulativeMetrics.set(key, prev + extra[key]);
        }
      }
    }

    // 2. Evaluate candidate definitions indexed by primary and extra metrics
    let unlocks: AchievementUnlockEvent[] | null = null;
    unlocks = this.evaluateBucket(event.metric, event, gen, unlocks);

    if (extra !== undefined) {
      for (const key in extra) {
        if (
          Object.prototype.hasOwnProperty.call(extra, key) &&
          key !== event.metric
        ) {
          unlocks = this.evaluateBucket(key, event, gen, unlocks);
        }
      }
    }

    return unlocks ?? EMPTY_UNLOCKS;
  }

  private evaluateBucket(
    metric: string,
    event: AchievementTelemetryEvent,
    gen: number,
    unlocks: AchievementUnlockEvent[] | null
  ): AchievementUnlockEvent[] | null {
    const bucket = this.definitionsByMetric.get(metric);
    if (bucket === undefined) {
      return unlocks;
    }

    for (let i = 0; i < bucket.length; i++) {
      const def = bucket[i];
      if (this.unlockedIds.has(def.id)) {
        continue;
      }
      if (this.lastEvaluatedGen.get(def.id) === gen) {
        continue;
      }
      this.lastEvaluatedGen.set(def.id, gen);

      if (this.evaluateCriteria(def.criteria, event)) {
        this.unlockedIds.add(def.id);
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
        if (event.context !== undefined) {
          unlock.context = event.context;
        }
        unlocks.push(unlock);
      }
    }

    return unlocks;
  }

  private evaluateCriteria(
    criteria: AchievementCriteria,
    event: AchievementTelemetryEvent
  ): boolean {
    switch (criteria.type) {
      case 'threshold': {
        if (criteria.scope === 'cumulative') {
          const total = this.cumulativeMetrics.get(criteria.metric) ?? 0;
          return compareValue(total, criteria.operator, criteria.targetValue);
        }
        const current = getEventMetricValue(event, criteria.metric);
        if (current === undefined) {
          return false;
        }
        return compareValue(current, criteria.operator, criteria.targetValue);
      }
      case 'cumulative': {
        const total = this.cumulativeMetrics.get(criteria.metric) ?? 0;
        return compareValue(total, criteria.operator, criteria.targetValue);
      }
      case 'streak': {
        const key = this.streakKeys.get(criteria);
        if (key === undefined) {
          return false;
        }
        const currentVal = getEventMetricValue(event, criteria.metric);
        let streakCount = this.streaks.get(key) ?? 0;
        if (currentVal !== undefined) {
          if (compareValue(currentVal, criteria.operator, criteria.targetValue)) {
            streakCount += 1;
            this.streaks.set(key, streakCount);
          } else if (criteria.resetOnFail !== false) {
            streakCount = 0;
            this.streaks.set(key, 0);
          }
        }
        return streakCount >= criteria.streakCount;
      }
      case 'all': {
        let allMet = true;
        for (let i = 0; i < criteria.rules.length; i++) {
          // Do not short-circuit so streak counters on later rules stay accurate.
          if (!this.evaluateCriteria(criteria.rules[i], event)) {
            allMet = false;
          }
        }
        return allMet;
      }
      case 'any': {
        let anyMet = false;
        for (let i = 0; i < criteria.rules.length; i++) {
          if (this.evaluateCriteria(criteria.rules[i], event)) {
            anyMet = true;
          }
        }
        return anyMet;
      }
    }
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

  getMetricValue(metric: string): number {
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
    for (const key of Object.keys(state.metrics)) {
      this.cumulativeMetrics.set(key, state.metrics[key]);
    }
    this.streaks.clear();
    for (const key of Object.keys(state.streaks)) {
      this.streaks.set(key, state.streaks[key]);
    }
    this.updatedAt = state.updatedAt;
  }

  reset(): void {
    this.cumulativeMetrics.clear();
    this.streaks.clear();
    this.unlockedIds.clear();
    this.lastEvaluatedGen.clear();
    this.evalGeneration = 0;
    this.updatedAt = 0;
  }
}
