import type { AnalyticsEvent } from './index';

export interface StoredOfflineEvent {
  id: number;
  appId: string;
  event: AnalyticsEvent;
  leaseOwner?: string | null;
  leaseExpiresAt?: number;
}

export interface EnqueueResult {
  persisted: boolean;
  id: number | null;
}

export interface ClaimBatchResult {
  claimToken: string;
  items: StoredOfflineEvent[];
}

export interface BacklogStatus {
  hasAnyBacklog: boolean;
  hasClaimable: boolean;
  nextLeaseExpiryMs: number | null;
}

export interface OfflineQueueStore {
  readonly persistent: boolean;
  enqueue(event: AnalyticsEvent, maxQueueSize: number): Promise<EnqueueResult>;
  claimBatch(batchSize: number, leaseMs: number): Promise<ClaimBatchResult>;
  renewLease(ids: number[], claimToken: string, leaseMs: number): Promise<void>;
  remove(ids: number[], claimToken?: string): Promise<void>;
  release(ids: number[], claimToken: string, maxQueueSize: number): Promise<void>;
  getBacklogStatus(): Promise<BacklogStatus>;
  close(): void;
}

const DEFAULT_STORE_NAME = 'digitalcanopy_analytics_queue';
const OBJECT_STORE_NAME = 'events';
const APP_ID_INDEX = 'by_appId';

function createUniqueToken(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `claim_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

function createNoopStore(): OfflineQueueStore {
  return {
    persistent: false,
    async enqueue() {
      return { persisted: false, id: null };
    },
    async claimBatch() {
      return { claimToken: '', items: [] };
    },
    async renewLease() {},
    async remove() {},
    async release() {},
    async getBacklogStatus() {
      return { hasAnyBacklog: false, hasClaimable: false, nextLeaseExpiryMs: null };
    },
    close() {},
  };
}

function getIndexedDbFactory(): IDBFactory | null {
  try {
    if (typeof globalThis !== 'undefined' && 'indexedDB' in globalThis && globalThis.indexedDB) {
      return globalThis.indexedDB;
    }
    if (typeof window !== 'undefined' && window.indexedDB) {
      return window.indexedDB;
    }
  } catch {
    return null;
  }
  return null;
}

function isRowClaimable(row: StoredOfflineEvent, now: number): boolean {
  return !row.leaseOwner || (row.leaseExpiresAt ?? 0) <= now;
}

export function createIndexedDbOfflineQueue(
  appId: string,
  storeName: string = DEFAULT_STORE_NAME
): OfflineQueueStore {
  const idbFactory = getIndexedDbFactory();
  if (!idbFactory) {
    return createNoopStore();
  }

  let dbPromise: Promise<IDBDatabase | null> | null = null;
  let openedDb: IDBDatabase | null = null;
  let opChain: Promise<unknown> = Promise.resolve();

  function enqueueOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = opChain.then(fn, fn);
    opChain = next.catch(() => undefined);
    return next;
  }

  function openDatabase(): Promise<IDBDatabase | null> {
    if (openedDb) return Promise.resolve(openedDb);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = idbFactory!.open(storeName || DEFAULT_STORE_NAME, 1);

        request.onupgradeneeded = () => {
          const db = request.result;
          const store = db.objectStoreNames.contains(OBJECT_STORE_NAME)
            ? request.transaction?.objectStore(OBJECT_STORE_NAME)
            : db.createObjectStore(OBJECT_STORE_NAME, { keyPath: 'id', autoIncrement: true });
          if (store && !store.indexNames.contains(APP_ID_INDEX)) {
            store.createIndex(APP_ID_INDEX, 'appId', { unique: false });
          }
        };

        request.onsuccess = () => {
          openedDb = request.result;
          openedDb.onclose = () => {
            openedDb = null;
            dbPromise = null;
          };
          openedDb.onversionchange = () => {
            openedDb?.close();
            openedDb = null;
            dbPromise = null;
          };
          resolve(openedDb);
        };

        request.onerror = () => {
          dbPromise = null;
          resolve(null);
        };

        request.onblocked = () => {
          dbPromise = null;
          resolve(null);
        };
      } catch {
        dbPromise = null;
        resolve(null);
      }
    });

    return dbPromise;
  }

  function readAppRows(store: IDBObjectStore): IDBRequest<StoredOfflineEvent[]> {
    const index = store.index(APP_ID_INDEX);
    const range = typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(appId) : undefined;
    return index.getAll(range) as IDBRequest<StoredOfflineEvent[]>;
  }

  function normalizeRows(raw: unknown): StoredOfflineEvent[] {
    const rows = Array.isArray(raw) ? (raw as StoredOfflineEvent[]) : [];
    return rows
      .filter((row) => row && row.appId === appId && typeof row.id === 'number' && row.event)
      .sort((a, b) => a.id - b.id);
  }

  function evictWaitingExcess(
    store: IDBObjectStore,
    rows: StoredOfflineEvent[],
    maxQueueSize: number,
    now: number,
    protectedId?: number | null
  ): Set<number> {
    const deleted = new Set<number>();
    const waitingRows = rows.filter((row) => isRowClaimable(row, now));
    if (waitingRows.length <= maxQueueSize) return deleted;

    let excess = waitingRows.length - maxQueueSize;
    const evictable =
      protectedId != null
        ? [...waitingRows.filter((r) => r.id !== protectedId), ...waitingRows.filter((r) => r.id === protectedId)]
        : waitingRows;

    for (const row of evictable) {
      if (excess <= 0) break;
      store.delete(row.id);
      deleted.add(row.id);
      excess -= 1;
    }
    return deleted;
  }

  return {
    persistent: true,

    enqueue(event: AnalyticsEvent, maxQueueSize: number): Promise<EnqueueResult> {
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return { persisted: false, id: null };

        return new Promise<EnqueueResult>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            let insertedId: number | null = null;
            let deletedInserted = false;
            let settled = false;

            const finish = (result: EnqueueResult) => {
              if (settled) return;
              settled = true;
              resolve(result);
            };

            tx.oncomplete = () => {
              const persisted = insertedId !== null && !deletedInserted;
              finish({ persisted, id: persisted ? insertedId : null });
            };
            tx.onerror = () => finish({ persisted: false, id: null });
            tx.onabort = () => finish({ persisted: false, id: null });

            const addReq = store.add({
              appId,
              event,
              leaseOwner: null,
              leaseExpiresAt: 0,
            });

            addReq.onsuccess = () => {
              insertedId = typeof addReq.result === 'number' ? addReq.result : null;
              const listReq = readAppRows(store);
              listReq.onsuccess = () => {
                const rows = normalizeRows(listReq.result);
                const deleted = evictWaitingExcess(store, rows, maxQueueSize, Date.now(), insertedId);
                if (insertedId !== null && deleted.has(insertedId)) {
                  deletedInserted = true;
                }
              };
            };
          } catch {
            resolve({ persisted: false, id: null });
          }
        });
      });
    },

    claimBatch(batchSize: number, leaseMs: number): Promise<ClaimBatchResult> {
      const claimToken = createUniqueToken();
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return { claimToken, items: [] };

        return new Promise<ClaimBatchResult>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            const claimed: StoredOfflineEvent[] = [];
            let settled = false;

            const finish = (items: StoredOfflineEvent[]) => {
              if (settled) return;
              settled = true;
              resolve({ claimToken, items });
            };

            tx.oncomplete = () => finish(claimed);
            tx.onerror = () => finish([]);
            tx.onabort = () => finish([]);

            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              const now = Date.now();
              const available = normalizeRows(listReq.result)
                .filter((row) => isRowClaimable(row, now))
                .slice(0, batchSize);

              for (const row of available) {
                const updated: StoredOfflineEvent = {
                  ...row,
                  leaseOwner: claimToken,
                  leaseExpiresAt: now + leaseMs,
                };
                store.put(updated);
                claimed.push(updated);
              }
            };
          } catch {
            resolve({ claimToken, items: [] });
          }
        });
      });
    },

    renewLease(ids: number[], claimToken: string, leaseMs: number): Promise<void> {
      if (ids.length === 0 || !claimToken) return Promise.resolve();
      const idSet = new Set(ids);
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return;

        return new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();

            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              const now = Date.now();
              for (const row of normalizeRows(listReq.result)) {
                if (idSet.has(row.id) && row.leaseOwner === claimToken) {
                  store.put({
                    ...row,
                    leaseExpiresAt: now + leaseMs,
                  });
                }
              }
            };
          } catch {
            resolve();
          }
        });
      });
    },

    remove(ids: number[], claimToken?: string): Promise<void> {
      if (ids.length === 0) return Promise.resolve();
      const idSet = new Set(ids);
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return;

        return new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();

            if (!claimToken) {
              for (const id of ids) {
                store.delete(id);
              }
              return;
            }

            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              for (const row of normalizeRows(listReq.result)) {
                if (idSet.has(row.id) && row.leaseOwner === claimToken) {
                  store.delete(row.id);
                }
              }
            };
          } catch {
            resolve();
          }
        });
      });
    },

    release(ids: number[], claimToken: string, maxQueueSize: number): Promise<void> {
      if (ids.length === 0 || !claimToken) return Promise.resolve();
      const idSet = new Set(ids);
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return;

        return new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();

            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              const now = Date.now();
              const rows = normalizeRows(listReq.result);
              const updatedRows = rows.map((row) => {
                if (idSet.has(row.id) && row.leaseOwner === claimToken) {
                  const released: StoredOfflineEvent = {
                    ...row,
                    leaseOwner: null,
                    leaseExpiresAt: 0,
                  };
                  store.put(released);
                  return released;
                }
                return row;
              });
              evictWaitingExcess(store, updatedRows, maxQueueSize, now);
            };
          } catch {
            resolve();
          }
        });
      });
    },

    getBacklogStatus(): Promise<BacklogStatus> {
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) {
          return { hasAnyBacklog: false, hasClaimable: false, nextLeaseExpiryMs: null };
        }

        return new Promise<BacklogStatus>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readonly');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              const now = Date.now();
              const rows = normalizeRows(listReq.result);
              let hasClaimable = false;
              let nextLeaseExpiryMs: number | null = null;

              for (const row of rows) {
                if (isRowClaimable(row, now)) {
                  hasClaimable = true;
                } else if (typeof row.leaseExpiresAt === 'number') {
                  nextLeaseExpiryMs =
                    nextLeaseExpiryMs === null
                      ? row.leaseExpiresAt
                      : Math.min(nextLeaseExpiryMs, row.leaseExpiresAt);
                }
              }

              resolve({
                hasAnyBacklog: rows.length > 0,
                hasClaimable,
                nextLeaseExpiryMs,
              });
            };
            listReq.onerror = () =>
              resolve({ hasAnyBacklog: false, hasClaimable: false, nextLeaseExpiryMs: null });
            tx.onerror = () =>
              resolve({ hasAnyBacklog: false, hasClaimable: false, nextLeaseExpiryMs: null });
          } catch {
            resolve({ hasAnyBacklog: false, hasClaimable: false, nextLeaseExpiryMs: null });
          }
        });
      });
    },

    close(): void {
      if (openedDb) {
        try {
          openedDb.close();
        } catch {
          // Ignore close errors during teardown
        }
        openedDb = null;
      }
      dbPromise = null;
    },
  };
}
