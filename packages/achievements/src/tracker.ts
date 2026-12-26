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
 * Serializes and coalesces storage writes and preserves pending unlocks even
 * when opened without a sync adapter.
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

  private preservedPendingUnlocks: AchievementUnlockEvent[] = [];
  private preservedPendingIds = new Set<string>();
  private writeChain: Promise<void> = Promise.resolve();
  private persistDirty = false;
  private drainScheduled = false;
  private isFlushing = false;
  private followUpAutoFlush = false;

  constructor(options: AchievementTrackerOptions) {
    this.evaluator = new AchievementEvaluator(options.definitions);
    this.storage = options.storage ?? new MemoryStorageAdapter();
    this.sync = options.sync;
    this.autoFlush = options.autoFlush ?? false;
  }

  async init(): Promise<void> {
    const task = this.writeChain.then(async () => {
      const saved = await this.storage.loadState();
      if (saved !== null) {
        this.evaluator.hydrateState(saved);
        if (this.sync !== undefined) {
          this.sync.hydrateQueue(saved.pendingUnlocks);
          this.preservedPendingUnlocks = [];
          this.preservedPendingIds.clear();
        } else {
          this.hydratePreservedPending(saved.pendingUnlocks);
        }
      }
    });
    this.writeChain = task.catch(() => {});
    return task;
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
    const prevVersion = this.evaluator.getStateVersion();
    const unlocks = this.evaluator.recordTelemetry(event);
    const changed =
      this.evaluator.getStateVersion() !== prevVersion || unlocks.length > 0;

    if (!changed) {
      return unlocks;
    }

    for (let i = 0; i < unlocks.length; i++) {
      const unlock = unlocks[i];
      if (this.sync !== undefined) {
        this.sync.enqueueUnlock(unlock);
      } else {
        this.enqueuePreservedPending(unlock);
      }
      this.emit('unlock', unlock);
    }

    this.schedulePersist();

    if (this.autoFlush && this.sync !== undefined && unlocks.length > 0) {
      if (this.isFlushing) {
        this.followUpAutoFlush = true;
      } else {
        void this.flushSync();
      }
    }

    return unlocks;
  }

  private schedulePersist(): void {
    this.persistDirty = true;
    if (this.drainScheduled) {
      return;
    }
    this.drainScheduled = true;
    const task = this.writeChain.then(() => this.drainPersistLoop());
    this.writeChain = task.catch(() => {});
  }

  private async drainPersistLoop(): Promise<void> {
    this.drainScheduled = false;
    while (this.persistDirty) {
      this.persistDirty = false;
      try {
        const pending = this.getPendingUnlocks();
        await this.storage.saveState(this.evaluator.exportState(pending));
      } catch (err) {
        this.emit('error', err);
      }
    }
  }

  async persistState(): Promise<void> {
    this.schedulePersist();
    await this.writeChain;
  }

  async waitForIdle(): Promise<void> {
    await this.writeChain;
  }

  async flushSync(): Promise<FlushResult> {
    if (this.sync === undefined) {
      const remaining = this.preservedPendingUnlocks.length;
      return { attempted: 0, synced: 0, failed: 0, remaining, batches: 0 };
    }

    if (this.isFlushing) {
      this.followUpAutoFlush = true;
      const result = await this.sync.flushQueue();
      return result;
    }

    this.isFlushing = true;
    let result: FlushResult;
    try {
      result = await this.sync.flushQueue();
      await this.persistState();
      this.emit('sync', result);
    } catch (err) {
      this.emit('error', err);
      const pending = this.sync.getPendingQueue();
      result = {
        attempted: pending.length,
        synced: 0,
        failed: pending.length,
        remaining: pending.length,
        batches: 0,
        error: err,
      };
    } finally {
      this.isFlushing = false;
    }

    if (this.followUpAutoFlush) {
      this.followUpAutoFlush = false;
      // Only trigger a follow-up flush when the previous flush had no failures,
      // avoiding tight retry loops while offline or experiencing server errors.
      if (result.failed === 0 && this.getPendingSyncCount() > 0) {
        void this.flushSync();
      }
    }

    return result;
  }

  isUnlocked(achievementId: string): boolean {
    return this.evaluator.isUnlocked(achievementId);
  }

  getUnlockedIds(): string[] {
    return this.evaluator.getUnlockedIds();
  }

  getPendingSyncCount(): number {
    return this.getPendingUnlocks().length;
  }

  getDefinitions(): AchievementDefinition[] {
    return this.evaluator.getDefinitions();
  }

  async reset(): Promise<void> {
    this.persistDirty = false;
    this.followUpAutoFlush = false;
    const task = this.writeChain.then(async () => {
      this.persistDirty = false;
      this.evaluator.reset();
      this.preservedPendingUnlocks = [];
      this.preservedPendingIds.clear();
      if (this.sync !== undefined) {
        this.sync.hydrateQueue([]);
      }
      if (typeof this.storage.clearState === 'function') {
        await this.storage.clearState();
      } else {
        await this.storage.saveState(this.evaluator.exportState([]));
      }
    });
    this.writeChain = task.catch(() => {});
    return task;
  }

  private getPendingUnlocks(): AchievementUnlockEvent[] {
    return this.sync !== undefined
      ? this.sync.getPendingQueue()
      : this.preservedPendingUnlocks.slice();
  }

  private hydratePreservedPending(unlocks: readonly AchievementUnlockEvent[]): void {
    this.preservedPendingUnlocks = [];
    this.preservedPendingIds.clear();
    for (let i = 0; i < unlocks.length; i++) {
      this.enqueuePreservedPending(unlocks[i]);
    }
  }

  private enqueuePreservedPending(unlock: AchievementUnlockEvent): void {
    if (this.preservedPendingIds.has(unlock.achievementId)) {
      return;
    }
    this.preservedPendingIds.add(unlock.achievementId);
    this.preservedPendingUnlocks.push(unlock);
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
