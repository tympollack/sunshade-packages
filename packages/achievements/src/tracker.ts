import { AchievementEvaluator } from './evaluator';
import {
  IAchievementStorageAdapter,
  MemoryStorageAdapter,
} from './adapters/storage';
import { FlushResult, IAchievementSyncAdapter } from './adapters/sync';
import {
  AchievementDefinition,
  AchievementTelemetryEvent,
  AchievementUnlockEvent,
} from './schemas';

export type TrackerEventMap = {
  unlock: AchievementUnlockEvent;
  sync: FlushResult;
  error: unknown;
};

export type TrackerEventName = keyof TrackerEventMap;
export type TrackerEventListener<K extends TrackerEventName> = (
  payload: TrackerEventMap[K]
) => void;

export interface AchievementTrackerOptions {
  definitions: readonly AchievementDefinition[];
  storage?: IAchievementStorageAdapter;
  sync?: IAchievementSyncAdapter;
  autoFlush?: boolean;
}

/**
 * High-level facade composing `AchievementEvaluator`, an optional storage
 * adapter, and an optional offline-first sync adapter with typed event hooks.
 */
export class AchievementTracker {
  private readonly evaluator: AchievementEvaluator;
  private readonly storage: IAchievementStorageAdapter;
  private readonly sync?: IAchievementSyncAdapter;
  private readonly autoFlush: boolean;
  private readonly listeners: {
    unlock: Set<TrackerEventListener<'unlock'>>;
    sync: Set<TrackerEventListener<'sync'>>;
    error: Set<TrackerEventListener<'error'>>;
  } = {
    unlock: new Set(),
    sync: new Set(),
    error: new Set(),
  };

  constructor(options: AchievementTrackerOptions) {
    this.evaluator = new AchievementEvaluator(options.definitions);
    this.storage = options.storage ?? new MemoryStorageAdapter();
    this.sync = options.sync;
    this.autoFlush = options.autoFlush ?? false;
  }

  async init(): Promise<void> {
    const saved = await this.storage.loadState();
    if (saved !== null) {
      this.evaluator.hydrateState(saved);
      if (this.sync !== undefined) {
        this.sync.hydrateQueue(saved.pendingUnlocks);
      }
    }
  }

  on<K extends TrackerEventName>(
    event: K,
    listener: TrackerEventListener<K>
  ): () => void {
    (this.listeners[event] as Set<TrackerEventListener<K>>).add(listener);
    return () => this.off(event, listener);
  }

  off<K extends TrackerEventName>(
    event: K,
    listener: TrackerEventListener<K>
  ): void {
    (this.listeners[event] as Set<TrackerEventListener<K>>).delete(listener);
  }

  recordTelemetry(
    event: AchievementTelemetryEvent
  ): readonly AchievementUnlockEvent[] {
    const unlocks = this.evaluator.recordTelemetry(event);
    if (unlocks.length === 0) {
      return unlocks;
    }

    for (let i = 0; i < unlocks.length; i++) {
      const unlock = unlocks[i];
      if (this.sync !== undefined) {
        this.sync.enqueueUnlock(unlock);
      }
      this.emit('unlock', unlock);
    }

    void this.persistState();

    if (this.autoFlush && this.sync !== undefined) {
      void this.flushSync();
    }

    return unlocks;
  }

  async persistState(): Promise<void> {
    try {
      const pending = this.sync !== undefined ? this.sync.getPendingQueue() : [];
      await this.storage.saveState(this.evaluator.exportState(pending));
    } catch (err) {
      this.emit('error', err);
    }
  }

  async flushSync(): Promise<FlushResult> {
    if (this.sync === undefined) {
      return { attempted: 0, synced: 0, failed: 0, remaining: 0, batches: 0 };
    }
    try {
      const result = await this.sync.flushQueue();
      await this.persistState();
      this.emit('sync', result);
      return result;
    } catch (err) {
      this.emit('error', err);
      const pending = this.sync.getPendingQueue();
      return {
        attempted: pending.length,
        synced: 0,
        failed: pending.length,
        remaining: pending.length,
        batches: 0,
        error: err,
      };
    }
  }

  isUnlocked(achievementId: string): boolean {
    return this.evaluator.isUnlocked(achievementId);
  }

  getUnlockedIds(): string[] {
    return this.evaluator.getUnlockedIds();
  }

  getPendingSyncCount(): number {
    return this.sync !== undefined ? this.sync.getPendingQueue().length : 0;
  }

  getDefinitions(): AchievementDefinition[] {
    return this.evaluator.getDefinitions();
  }

  async reset(): Promise<void> {
    this.evaluator.reset();
    if (this.sync !== undefined) {
      this.sync.hydrateQueue([]);
    }
    if (typeof this.storage.clearState === 'function') {
      await this.storage.clearState();
    } else {
      await this.storage.saveState(this.evaluator.exportState([]));
    }
  }

  private emit<K extends TrackerEventName>(
    event: K,
    payload: TrackerEventMap[K]
  ): void {
    const set = this.listeners[event] as Set<TrackerEventListener<K>>;
    set.forEach((listener) => {
      listener(payload);
    });
  }
}
