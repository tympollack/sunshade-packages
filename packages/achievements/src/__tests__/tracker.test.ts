import { describe, it, expect, vi } from 'vitest';
import {
  AchievementTracker,
  BatchHttpSyncAdapter,
  LocalStorageAdapter,
  type AchievementDefinition,
  type IAchievementStorageAdapter,
  type StorageLike,
  type TrackerState,
} from '../index';

const DEFS: AchievementDefinition[] = [
  {
    id: 'fire_finger:first_burn',
    appId: 'fire_finger',
    name: 'First Burn',
    description: 'Clear Stage 1.',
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
    id: 'fire_finger:marathon',
    appId: 'fire_finger',
    name: 'Marathon',
    description: 'Clear 5 stages.',
    category: 'mastery',
    points: 120,
    criteria: {
      type: 'cumulative',
      metric: 'stages_cleared',
      operator: 'gte',
      targetValue: 5,
    },
  },
];

function createFakeStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe('AchievementTracker', () => {
  it('queues unlocks offline, persists across reload, and flushes on reconnect', async () => {
    const fakeStorage = createFakeStorage();
    let online = false;
    const syncedRemote: string[] = [];

    const makeTracker = () =>
      new AchievementTracker({
        definitions: DEFS,
        storage: new LocalStorageAdapter({ storage: fakeStorage, storageKey: 'ff:ach' }),
        sync: new BatchHttpSyncAdapter({
          maxRetries: 0,
          baseDelayMs: 0,
          transport: async (batch) => {
            if (!online) {
              throw new Error('Offline');
            }
            for (const item of batch) {
              syncedRemote.push(item.achievementId);
            }
            return { syncedIds: batch.map((b) => b.achievementId), failedIds: [] };
          },
        }),
      });

    const tracker1 = makeTracker();
    await tracker1.init();
    const onUnlock = vi.fn();
    tracker1.on('unlock', onUnlock);

    tracker1.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 100 });
    tracker1.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 200 });
    expect(onUnlock).toHaveBeenCalledTimes(1);
    expect(tracker1.getPendingSyncCount()).toBe(1);

    const offlineFlush = await tracker1.flushSync();
    expect(offlineFlush.remaining).toBe(1);
    expect(syncedRemote).toEqual([]);

    const tracker2 = makeTracker();
    await tracker2.init();
    expect(tracker2.isUnlocked('fire_finger:first_burn')).toBe(true);
    expect(tracker2.getPendingSyncCount()).toBe(1);

    online = true;
    const onlineFlush = await tracker2.flushSync();
    expect(onlineFlush.synced).toBe(1);
    expect(onlineFlush.remaining).toBe(0);
    expect(syncedRemote).toEqual(['fire_finger:first_burn']);
    expect(tracker2.getPendingSyncCount()).toBe(0);
  });

  it('persists partial cumulative progress across reload before unlock', async () => {
    const fakeStorage = createFakeStorage();
    const storage = new LocalStorageAdapter({ storage: fakeStorage, storageKey: 'ff:prog' });

    const tracker1 = new AchievementTracker({ definitions: DEFS, storage });
    await tracker1.init();
    for (let i = 0; i < 4; i++) {
      expect(
        tracker1.recordTelemetry({ metric: 'stages_cleared', value: 1, timestamp: 100 + i })
      ).toHaveLength(0);
    }
    await tracker1.waitForIdle();

    const tracker2 = new AchievementTracker({ definitions: DEFS, storage });
    await tracker2.init();
    const unlocked = tracker2.recordTelemetry({
      metric: 'stages_cleared',
      value: 1,
      timestamp: 500,
    });
    expect(unlocked.map((u) => u.achievementId)).toEqual(['fire_finger:marathon']);
  });

  it('serializes async saves so older writes never overwrite newer unlocks', async () => {
    const stateBox: { value: TrackerState | null } = { value: null };
    const resolvers: Array<() => void> = [];
    const savedCounts: number[] = [];

    const storage: IAchievementStorageAdapter = {
      loadState: async () => stateBox.value,
      saveState: (state) => {
        savedCounts.push(state.unlockedIds.length);
        return new Promise<void>((resolve) => {
          resolvers.push(() => {
            stateBox.value = state;
            resolve();
          });
        });
      },
    };

    const tracker = new AchievementTracker({ definitions: DEFS, storage });
    await tracker.init();

    // Trigger two rapid unlocks
    tracker.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 10 });
    tracker.recordTelemetry({ metric: 'stages_cleared', value: 5, timestamp: 20 });

    // Because writes are serialized, only the first save is currently in flight
    await Promise.resolve();
    expect(resolvers).toHaveLength(1);
    resolvers[0]();

    // Wait for the coalesced/serialized write containing BOTH unlocks
    await tracker.waitForIdle();
    expect(stateBox.value?.unlockedIds.sort()).toEqual([
      'fire_finger:first_burn',
      'fire_finger:marathon',
    ]);
  });

  it('preserves pending unlocks when reopened without a sync adapter', async () => {
    const fakeStorage = createFakeStorage();
    const storage = new LocalStorageAdapter({ storage: fakeStorage, storageKey: 'ff:nosync' });
    const synced: string[] = [];

    const makeSync = () =>
      new BatchHttpSyncAdapter({
        maxRetries: 0,
        baseDelayMs: 0,
        transport: async (batch) => {
          for (const item of batch) synced.push(item.achievementId);
          return { syncedIds: batch.map((b) => b.achievementId), failedIds: [] };
        },
      });

    // Session 1: earn first achievement without sync adapter
    const t1 = new AchievementTracker({ definitions: DEFS, storage });
    await t1.init();
    t1.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 10 });
    await t1.waitForIdle();
    expect(t1.getPendingSyncCount()).toBe(1);

    // Session 2: reopen without sync adapter, unlock a second achievement
    const t2 = new AchievementTracker({ definitions: DEFS, storage });
    await t2.init();
    expect(t2.getPendingSyncCount()).toBe(1);
    t2.recordTelemetry({ metric: 'stages_cleared', value: 5, timestamp: 20 });
    await t2.waitForIdle();
    expect(t2.getPendingSyncCount()).toBe(2);

    // Session 3: reopen WITH sync adapter -> both pending unlocks flush
    const t3 = new AchievementTracker({ definitions: DEFS, storage, sync: makeSync() });
    await t3.init();
    expect(t3.getPendingSyncCount()).toBe(2);
    const res = await t3.flushSync();
    expect(res.synced).toBe(2);
    expect(synced.sort()).toEqual(['fire_finger:first_burn', 'fire_finger:marathon']);
  });

  it('runs follow-up autoFlush for unlocks earned during an active upload', async () => {
    const uploaded: string[] = [];
    let resolveFirstBatch!: () => void;
    let firstCall = true;
    let shouldFail = false;
    let callCount = 0;

    const sync = new BatchHttpSyncAdapter({
      maxRetries: 0,
      baseDelayMs: 0,
      transport: async (batch) => {
        callCount += 1;
        if (shouldFail) {
          throw new Error('Offline');
        }
        if (firstCall) {
          firstCall = false;
          await new Promise<void>((resolve) => {
            resolveFirstBatch = resolve;
          });
        }
        for (const item of batch) uploaded.push(item.achievementId);
        return { syncedIds: batch.map((b) => b.achievementId), failedIds: [] };
      },
    });

    const tracker = new AchievementTracker({
      definitions: DEFS,
      sync,
      autoFlush: true,
    });
    await tracker.init();

    // First unlock starts upload (blocks on resolveFirstBatch)
    tracker.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 100 });
    // Second unlock arrives mid-upload
    tracker.recordTelemetry({ metric: 'stages_cleared', value: 5, timestamp: 200 });

    resolveFirstBatch();
    // Wait for follow-up flush to settle
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(uploaded.sort()).toEqual(['fire_finger:first_burn', 'fire_finger:marathon']);
    expect(tracker.getPendingSyncCount()).toBe(0);

    // Ensure failure does NOT tight-loop
    shouldFail = true;
    const beforeCalls = callCount;
    await tracker.reset();
    tracker.recordTelemetry({ metric: 'stage_1_cleared', value: 1, timestamp: 300 });
    tracker.recordTelemetry({ metric: 'stages_cleared', value: 5, timestamp: 400 });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(callCount - beforeCalls).toBe(1);
  });
});
