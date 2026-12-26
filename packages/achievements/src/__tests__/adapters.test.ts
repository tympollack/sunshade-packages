import { describe, it, expect, vi } from 'vitest';
import {
  MemoryStorageAdapter,
  LocalStorageAdapter,
  BatchHttpSyncAdapter,
  createSupabaseUnlockTransport,
  type StorageLike,
} from '../adapters';
import type { AchievementUnlockEvent, TrackerState } from '../schemas';

function makeUnlock(index: number): AchievementUnlockEvent {
  return {
    achievementId: `fire_finger:ach_${index}`,
    appId: 'fire_finger',
    name: `Achievement ${index}`,
    description: `Test achievement ${index}`,
    category: 'mastery',
    points: 10,
    unlockedAt: new Date(1700000000000 + index * 1000).toISOString(),
    context: { index },
  };
}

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

describe('storage adapters', () => {
  it('MemoryStorageAdapter clones state on save and load', async () => {
    const adapter = new MemoryStorageAdapter();
    expect(await adapter.loadState()).toBeNull();

    const state: TrackerState = {
      unlockedIds: ['fire_finger:ach_1'],
      metrics: { runs: 2 },
      streaks: {},
      pendingUnlocks: [makeUnlock(1)],
      updatedAt: 100,
    };
    await adapter.saveState(state);
    state.unlockedIds.push('fire_finger:ach_2');

    const loaded = await adapter.loadState();
    expect(loaded?.unlockedIds).toEqual(['fire_finger:ach_1']);
    await adapter.clearState();
    expect(await adapter.loadState()).toBeNull();
  });

  it('LocalStorageAdapter validates stored JSON and rejects corrupted data', async () => {
    const fake = createFakeStorage();
    const adapter = new LocalStorageAdapter({ storageKey: 'test:ach', storage: fake });

    const state: TrackerState = {
      unlockedIds: ['fire_finger:ach_1'],
      metrics: { stages: 1 },
      streaks: {},
      pendingUnlocks: [makeUnlock(1)],
      updatedAt: 500,
    };
    await adapter.saveState(state);
    expect(await adapter.loadState()).toEqual(state);

    fake.setItem('test:ach', JSON.stringify({ broken: true }));
    expect(await adapter.loadState()).toBeNull();

    await adapter.clearState();
    expect(fake.getItem('test:ach')).toBeNull();
  });
});

describe('sync adapters', () => {
  it('batches unlocks up to 25 per dispatch and deduplicates by achievementId', async () => {
    const batchSizes: number[] = [];
    const sync = new BatchHttpSyncAdapter({
      maxBatchSize: 25,
      transport: async (batch) => {
        batchSizes.push(batch.length);
        return { syncedIds: batch.map((b) => b.achievementId), failedIds: [] };
      },
    });

    for (let i = 0; i < 60; i++) {
      sync.enqueueUnlock(makeUnlock(i));
    }
    // Duplicate should be ignored
    sync.enqueueUnlock(makeUnlock(0));

    expect(sync.getPendingQueue()).toHaveLength(60);
    const result = await sync.flushQueue();

    expect(batchSizes).toEqual([25, 25, 10]);
    expect(result.attempted).toBe(60);
    expect(result.synced).toBe(60);
    expect(result.failed).toBe(0);
    expect(result.remaining).toBe(0);
    expect(result.batches).toBe(3);
    expect(sync.getPendingQueue()).toHaveLength(0);
  });

  it('retries failed batches with exponential backoff and retains queue when offline', async () => {
    let online = false;
    const sleepCalls: number[] = [];
    const sync = new BatchHttpSyncAdapter({
      maxRetries: 2,
      baseDelayMs: 50,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      transport: async (batch) => {
        if (!online) {
          throw new Error('Network offline');
        }
        return { syncedIds: batch.map((b) => b.achievementId), failedIds: [] };
      },
    });

    sync.enqueueUnlock(makeUnlock(1));
    sync.enqueueUnlock(makeUnlock(2));

    const offlineResult = await sync.flushQueue();
    expect(offlineResult.synced).toBe(0);
    expect(offlineResult.remaining).toBe(2);
    expect(sleepCalls).toEqual([50, 100]);
    expect(sync.getPendingQueue()).toHaveLength(2);

    // Network comes back online
    online = true;
    const onlineResult = await sync.flushQueue();
    expect(onlineResult.synced).toBe(2);
    expect(onlineResult.remaining).toBe(0);
    expect(sync.getPendingQueue()).toHaveLength(0);
  });

  it('createSupabaseUnlockTransport calls schema("hub").rpc("unlock_achievement")', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { success: true }, error: null });
    const schema = vi.fn().mockReturnValue({ rpc });
    const transport = createSupabaseUnlockTransport({ rpc, schema });

    const unlock = makeUnlock(42);
    const res = await transport([unlock]);

    expect(schema).toHaveBeenCalledWith('hub');
    expect(rpc).toHaveBeenCalledWith('unlock_achievement', {
      p_achievement_id: 'fire_finger:ach_42',
      p_context: { index: 42 },
    });
    expect(res).toEqual({ syncedIds: ['fire_finger:ach_42'], failedIds: [] });
  });
});
