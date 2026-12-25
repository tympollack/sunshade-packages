import { AchievementUnlockEvent } from '../schemas';

export interface SyncBatchResult {
  syncedIds: string[];
  failedIds: string[];
  error?: unknown;
}

export interface FlushResult {
  attempted: number;
  synced: number;
  failed: number;
  remaining: number;
  batches: number;
  error?: unknown;
}

export type SyncTransport = (
  batch: readonly AchievementUnlockEvent[]
) => Promise<SyncBatchResult>;

/**
 * Offline-first sync adapter interface with zero Node or browser dependencies.
 */
export interface IAchievementSyncAdapter {
  enqueueUnlock(unlock: AchievementUnlockEvent): void;
  flushQueue(): Promise<FlushResult>;
  getPendingQueue(): AchievementUnlockEvent[];
  hydrateQueue(unlocks: readonly AchievementUnlockEvent[]): void;
}

export interface BatchHttpSyncAdapterOptions {
  transport: SyncTransport;
  maxBatchSize?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_BATCH_SIZE = 25;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 100;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Batched offline-first sync queue with deduplication by `achievementId`,
 * chunking (default max 25 events per dispatch), and exponential backoff retry.
 */
export class BatchHttpSyncAdapter implements IAchievementSyncAdapter {
  private readonly transport: SyncTransport;
  private readonly maxBatchSize: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private queue: AchievementUnlockEvent[] = [];
  private queuedIds = new Set<string>();
  private inFlightFlush: Promise<FlushResult> | null = null;

  constructor(options: BatchHttpSyncAdapterOptions) {
    this.transport = options.transport;
    this.maxBatchSize = Math.min(
      Math.max(1, options.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE),
      DEFAULT_MAX_BATCH_SIZE
    );
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
    this.sleep = options.sleep ?? defaultSleep;
  }

  enqueueUnlock(unlock: AchievementUnlockEvent): void {
    if (this.queuedIds.has(unlock.achievementId)) {
      return;
    }
    this.queuedIds.add(unlock.achievementId);
    this.queue.push(unlock);
  }

  hydrateQueue(unlocks: readonly AchievementUnlockEvent[]): void {
    this.queue = [];
    this.queuedIds.clear();
    for (let i = 0; i < unlocks.length; i++) {
      this.enqueueUnlock(unlocks[i]);
    }
  }

  getPendingQueue(): AchievementUnlockEvent[] {
    return this.queue.slice();
  }

  async flushQueue(): Promise<FlushResult> {
    if (this.inFlightFlush !== null) {
      return this.inFlightFlush;
    }
    this.inFlightFlush = this.runFlush().finally(() => {
      this.inFlightFlush = null;
    });
    return this.inFlightFlush;
  }

  private async runFlush(): Promise<FlushResult> {
    if (this.queue.length === 0) {
      return { attempted: 0, synced: 0, failed: 0, remaining: 0, batches: 0 };
    }

    const snapshot = this.queue.slice();
    const attempted = snapshot.length;
    let synced = 0;
    let failed = 0;
    let batches = 0;
    let lastError: unknown;
    const syncedIdSet = new Set<string>();

    for (let offset = 0; offset < snapshot.length; offset += this.maxBatchSize) {
      const batch = snapshot.slice(offset, offset + this.maxBatchSize);
      batches += 1;

      const outcome = await this.dispatchWithRetry(batch);
      for (let i = 0; i < outcome.syncedIds.length; i++) {
        syncedIdSet.add(outcome.syncedIds[i]);
      }
      synced += outcome.syncedIds.length;

      if (outcome.failedIds.length > 0) {
        failed += outcome.failedIds.length;
        lastError = outcome.error;
        // Stop on failing batch to preserve ordering and avoid hammering offline endpoint.
        break;
      }
    }

    // Retain any items not synced plus any items enqueued while flushing.
    const nextQueue: AchievementUnlockEvent[] = [];
    const nextIds = new Set<string>();
    for (let i = 0; i < this.queue.length; i++) {
      const item = this.queue[i];
      if (!syncedIdSet.has(item.achievementId) && !nextIds.has(item.achievementId)) {
        nextIds.add(item.achievementId);
        nextQueue.push(item);
      }
    }
    this.queue = nextQueue;
    this.queuedIds = nextIds;

    const result: FlushResult = {
      attempted,
      synced,
      failed: this.queue.length > 0 ? Math.max(failed, this.queue.length) : 0,
      remaining: this.queue.length,
      batches,
    };
    if (lastError !== undefined) {
      result.error = lastError;
    }
    return result;
  }

  private async dispatchWithRetry(
    batch: readonly AchievementUnlockEvent[]
  ): Promise<SyncBatchResult> {
    let pending = batch;
    const syncedIds: string[] = [];
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.transport(pending);
        for (let i = 0; i < res.syncedIds.length; i++) {
          syncedIds.push(res.syncedIds[i]);
        }
        if (res.failedIds.length === 0) {
          return { syncedIds, failedIds: [] };
        }
        lastError = res.error;
        const failedSet = new Set(res.failedIds);
        pending = pending.filter((item) => failedSet.has(item.achievementId));
        if (pending.length === 0) {
          return { syncedIds, failedIds: [] };
        }
      } catch (err) {
        lastError = err;
      }

      if (attempt < this.maxRetries && this.baseDelayMs > 0) {
        const delayMs = this.baseDelayMs * Math.pow(2, attempt);
        await this.sleep(delayMs);
      }
    }

    return {
      syncedIds,
      failedIds: pending.map((item) => item.achievementId),
      error: lastError,
    };
  }
}

export interface SupabaseRpcCaller {
  rpc(
    fn: string,
    args?: Record<string, unknown>
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export interface SupabaseUnlockClient extends SupabaseRpcCaller {
  schema?(schema: string): SupabaseRpcCaller;
}

export interface SupabaseUnlockTransportOptions {
  schema?: string;
  rpcName?: string;
}

/**
 * Structural adapter targeting Supabase RPC `hub.unlock_achievement`
 * (`p_achievement_id`, `p_context`) without depending on `@supabase/supabase-js`.
 */
export function createSupabaseUnlockTransport(
  client: SupabaseUnlockClient,
  options: SupabaseUnlockTransportOptions = {}
): SyncTransport {
  const schema = options.schema ?? 'hub';
  const rpcName = options.rpcName ?? 'unlock_achievement';

  return async (batch: readonly AchievementUnlockEvent[]): Promise<SyncBatchResult> => {
    const caller =
      typeof client.schema === 'function' ? client.schema(schema) : client;
    const syncedIds: string[] = [];
    const failedIds: string[] = [];
    let lastError: unknown;

    for (let i = 0; i < batch.length; i++) {
      const unlock = batch[i];
      try {
        const { error } = await caller.rpc(rpcName, {
          p_achievement_id: unlock.achievementId,
          p_context: unlock.context ?? {},
        });
        if (error) {
          failedIds.push(unlock.achievementId);
          lastError = error;
        } else {
          syncedIds.push(unlock.achievementId);
        }
      } catch (err) {
        failedIds.push(unlock.achievementId);
        lastError = err;
      }
    }

    const result: SyncBatchResult = { syncedIds, failedIds };
    if (lastError !== undefined) {
      result.error = lastError;
    }
    return result;
  };
}
