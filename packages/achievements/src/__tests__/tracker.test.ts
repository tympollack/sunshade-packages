import { describe, it, expect, vi } from 'vitest';
import {
  AchievementTracker,
  BatchHttpSyncAdapter,
  LocalStorageAdapter,
  type AchievementDefinition,
  type StorageLike,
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

    // Reload fresh tracker instance from persisted storage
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
});
