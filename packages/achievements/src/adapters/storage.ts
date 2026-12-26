import { TrackerState, TrackerStateSchema } from '../schemas';

/**
 * Storage interface for persisting achievement progression state and offline
 * unlock queues. Contains zero Node or browser runtime dependencies.
 */
export interface IAchievementStorageAdapter {
  loadState(): Promise<TrackerState | null>;
  saveState(state: TrackerState): Promise<void>;
  clearState?(): Promise<void>;
}

/**
 * Minimal synchronous key/value storage contract matching Web Storage
 * (`window.localStorage`) without referencing global types.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function cloneTrackerState(state: TrackerState): TrackerState {
  return {
    unlockedIds: state.unlockedIds.slice(),
    metrics: { ...state.metrics },
    streaks: { ...state.streaks },
    pendingUnlocks: state.pendingUnlocks.map((item) => ({
      ...item,
      ...(item.context !== undefined ? { context: { ...item.context } } : {}),
    })),
    updatedAt: state.updatedAt,
  };
}

/**
 * In-memory storage adapter suitable for tests, headless simulations, and SSR.
 */
export class MemoryStorageAdapter implements IAchievementStorageAdapter {
  private state: TrackerState | null = null;

  async loadState(): Promise<TrackerState | null> {
    if (this.state === null) {
      return null;
    }
    return cloneTrackerState(this.state);
  }

  async saveState(state: TrackerState): Promise<void> {
    this.state = cloneTrackerState(state);
  }

  async clearState(): Promise<void> {
    this.state = null;
  }
}

export interface LocalStorageAdapterOptions {
  storageKey?: string;
  storage?: StorageLike;
}

/**
 * Browser-safe Web Storage adapter that validates loaded payloads with
 * `TrackerStateSchema` and resolves `globalThis.localStorage` lazily at call time.
 */
export class LocalStorageAdapter implements IAchievementStorageAdapter {
  private readonly storageKey: string;
  private readonly injectedStorage?: StorageLike;

  constructor(options: LocalStorageAdapterOptions = {}) {
    this.storageKey = options.storageKey ?? 'digitalcanopy:achievements:v1';
    this.injectedStorage = options.storage;
  }

  private resolveStorage(): StorageLike | null {
    if (this.injectedStorage !== undefined) {
      return this.injectedStorage;
    }
    const maybeGlobal = globalThis as { localStorage?: StorageLike };
    if (
      maybeGlobal.localStorage !== undefined &&
      typeof maybeGlobal.localStorage.getItem === 'function' &&
      typeof maybeGlobal.localStorage.setItem === 'function'
    ) {
      return maybeGlobal.localStorage;
    }
    return null;
  }

  async loadState(): Promise<TrackerState | null> {
    const storage = this.resolveStorage();
    if (storage === null) {
      return null;
    }
    const raw = storage.getItem(this.storageKey);
    if (raw === null) {
      return null;
    }
    const parsedJson: unknown = JSON.parse(raw);
    const result = TrackerStateSchema.safeParse(parsedJson);
    if (!result.success) {
      return null;
    }
    return result.data;
  }

  async saveState(state: TrackerState): Promise<void> {
    const storage = this.resolveStorage();
    if (storage === null) {
      return;
    }
    const validated = TrackerStateSchema.parse(state);
    storage.setItem(this.storageKey, JSON.stringify(validated));
  }

  async clearState(): Promise<void> {
    const storage = this.resolveStorage();
    if (storage === null) {
      return;
    }
    storage.removeItem(this.storageKey);
  }
}
