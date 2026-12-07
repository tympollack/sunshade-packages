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

export interface OfflineQueueStore {
  readonly persistent: boolean;
  enqueue(event: AnalyticsEvent, maxQueueSize: number): Promise<EnqueueResult>;
  claimBatch(batchSize: number, leaseMs: number): Promise<StoredOfflineEvent[]>;
  remove(ids: number[]): Promise<void>;
  release(ids: number[]): Promise<void>;
  hasPending(): Promise<boolean>;
  close(): void;
}

const DEFAULT_STORE_NAME = 'digitalcanopy_analytics_queue';
const OBJECT_STORE_NAME = 'events';
const APP_ID_INDEX = 'by_appId';

function createClientToken(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `tab_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

function createNoopStore(): OfflineQueueStore {
  return {
    persistent: false,
    async enqueue() {
      return { persisted: false, id: null };
    },
    async claimBatch() {
      return [];
    },
    async remove() {},
    async release() {},
    async hasPending() {
      return false;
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

export function createIndexedDbOfflineQueue(
  appId: string,
  storeName: string = DEFAULT_STORE_NAME
): OfflineQueueStore {
  const idbFactory = getIndexedDbFactory();
  if (!idbFactory) {
    return createNoopStore();
  }

  const clientToken = createClientToken();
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
            let settled = false;

            const finish = (result: EnqueueResult) => {
              if (settled) return;
              settled = true;
              resolve(result);
            };

            tx.oncomplete = () => {
              finish({ persisted: insertedId !== null, id: insertedId });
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
                if (rows.length > maxQueueSize) {
                  let excess = rows.length - maxQueueSize;
                  const now = Date.now();
                  // Evict oldest unclaimed records first; fall back to oldest overall
                  const orderedForEviction = [
                    ...rows.filter((r) => !r.leaseOwner || (r.leaseExpiresAt ?? 0) <= now),
                    ...rows.filter((r) => Boolean(r.leaseOwner) && (r.leaseExpiresAt ?? 0) > now),
                  ];
                  for (const row of orderedForEviction) {
                    if (excess <= 0) break;
                    store.delete(row.id);
                    excess -= 1;
                  }
                }
              };
            };
          } catch {
            resolve({ persisted: false, id: null });
          }
        });
      });
    },

    claimBatch(batchSize: number, leaseMs: number): Promise<StoredOfflineEvent[]> {
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return [];

        return new Promise<StoredOfflineEvent[]>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            const claimed: StoredOfflineEvent[] = [];
            let settled = false;

            const finish = (rows: StoredOfflineEvent[]) => {
              if (settled) return;
              settled = true;
              resolve(rows);
            };

            tx.oncomplete = () => finish(claimed);
            tx.onerror = () => finish([]);
            tx.onabort = () => finish([]);

            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              const now = Date.now();
              const available = normalizeRows(listReq.result)
                .filter((row) => !row.leaseOwner || (row.leaseExpiresAt ?? 0) <= now)
                .slice(0, batchSize);

              for (const row of available) {
                const updated: StoredOfflineEvent = {
                  ...row,
                  leaseOwner: clientToken,
                  leaseExpiresAt: now + leaseMs,
                };
                store.put(updated);
                claimed.push(updated);
              }
            };
          } catch {
            resolve([]);
          }
        });
      });
    },

    remove(ids: number[]): Promise<void> {
      if (ids.length === 0) return Promise.resolve();
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return;

        return new Promise<void>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            for (const id of ids) {
              store.delete(id);
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch {
            resolve();
          }
        });
      });
    },

    release(ids: number[]): Promise<void> {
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

            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              for (const row of normalizeRows(listReq.result)) {
                if (idSet.has(row.id) && row.leaseOwner === clientToken) {
                  store.put({
                    ...row,
                    leaseOwner: null,
                    leaseExpiresAt: 0,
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

    hasPending(): Promise<boolean> {
      return enqueueOp(async () => {
        const db = await openDatabase();
        if (!db) return false;

        return new Promise<boolean>((resolve) => {
          try {
            const tx = db.transaction(OBJECT_STORE_NAME, 'readonly');
            const store = tx.objectStore(OBJECT_STORE_NAME);
            const listReq = readAppRows(store);
            listReq.onsuccess = () => {
              const now = Date.now();
              const pending = normalizeRows(listReq.result).some(
                (row) => !row.leaseOwner || (row.leaseExpiresAt ?? 0) <= now
              );
              resolve(pending);
            };
            listReq.onerror = () => resolve(false);
            tx.onerror = () => resolve(false);
          } catch {
            resolve(false);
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
