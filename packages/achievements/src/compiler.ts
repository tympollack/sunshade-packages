import {
  AchievementCriteria,
  AchievementDefinition,
  AchievementTelemetryEvent,
  ComparisonOperator,
  ThresholdScope,
} from './schemas';

export const APP_METRIC_SEP = '::';

export function scopedKey(appId: string, metric: string): string {
  return `${appId}${APP_METRIC_SEP}${metric}`;
}

export function compareValue(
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

export type CompiledCriteria =
  | {
      type: 'threshold';
      metric: string;
      operator: ComparisonOperator;
      targetValue: number;
      scope: ThresholdScope;
    }
  | {
      type: 'cumulative';
      metric: string;
      operator: ComparisonOperator;
      targetValue: number;
    }
  | {
      type: 'streak';
      metric: string;
      operator: ComparisonOperator;
      targetValue: number;
      streakCount: number;
      resetOnFail: boolean;
      streakKey: string;
    }
  | { type: 'all'; rules: CompiledCriteria[] }
  | { type: 'any'; rules: CompiledCriteria[] };

export interface CompiledDefinition {
  definition: AchievementDefinition;
  compiled: CompiledCriteria;
}

export function compileCriteria(
  criteria: AchievementCriteria,
  defId: string,
  outMetrics: Set<string>,
  streakCounter: { next: number }
): CompiledCriteria {
  switch (criteria.type) {
    case 'threshold':
      outMetrics.add(criteria.metric);
      return {
        type: 'threshold',
        metric: criteria.metric,
        operator: criteria.operator,
        targetValue: criteria.targetValue,
        scope: criteria.scope ?? 'event',
      };
    case 'cumulative':
      outMetrics.add(criteria.metric);
      return {
        type: 'cumulative',
        metric: criteria.metric,
        operator: criteria.operator,
        targetValue: criteria.targetValue,
      };
    case 'streak': {
      outMetrics.add(criteria.metric);
      const streakKey = `${defId}#s${streakCounter.next++}`;
      return {
        type: 'streak',
        metric: criteria.metric,
        operator: criteria.operator,
        targetValue: criteria.targetValue,
        streakCount: criteria.streakCount,
        resetOnFail: criteria.resetOnFail !== false,
        streakKey,
      };
    }
    case 'all':
      return {
        type: 'all',
        rules: criteria.rules.map((rule) =>
          compileCriteria(rule, defId, outMetrics, streakCounter)
        ),
      };
    case 'any':
      return {
        type: 'any',
        rules: criteria.rules.map((rule) =>
          compileCriteria(rule, defId, outMetrics, streakCounter)
        ),
      };
  }
}

export function getEventMetricValue(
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
