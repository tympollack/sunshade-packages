import type { AnalyticsEvent } from './index';

export interface StoredOfflineEvent {
  id: number;
  appId: string;
  event: AnalyticsEvent;
}

export interface OfflineQueueStore {
  readonly persistent: boolean;
  loadAll(): Promise<StoredOfflineEvent[]>;
  enqueue(event: AnalyticsEvent): Promise<number | null>;
  remove(ids: number[]): Promise<void>;
  close(): void;
}

const DEFAULT_STORE_NAME = 'digitalcanopy_analytics_queue';
const OBJECT_STORE_NAME = 'events';
const APP_ID_INDEX = 'by_appId';

function createNoopStore(): OfflineQueueStore {
  return {
    persistent: false,
    async loadAll() {
      return [];
    },
    async enqueue() {
      return null;
    },
    async remove() {},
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

  let dbPromise: Promise<IDBDatabase | null> | null = null;
  let openedDb: IDBDatabase | null = null;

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

  return {
    persistent: true,

    async loadAll(): Promise<StoredOfflineEvent[]> {
      const db = await openDatabase();
      if (!db) return [];

      return new Promise<StoredOfflineEvent[]>((resolve) => {
        try {
          const tx = db.transaction(OBJECT_STORE_NAME, 'readonly');
          const store = tx.objectStore(OBJECT_STORE_NAME);
          const index = store.index(APP_ID_INDEX);
          const range = typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(appId) : undefined;
          const request = index.getAll(range);

          request.onsuccess = () => {
            const rows = Array.isArray(request.result) ? (request.result as StoredOfflineEvent[]) : [];
            const filtered = rows
              .filter((row) => row && row.appId === appId && typeof row.id === 'number' && row.event)
              .sort((a, b) => a.id - b.id);
            resolve(filtered);
          };

          request.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    },

    async enqueue(event: AnalyticsEvent): Promise<number | null> {
      const db = await openDatabase();
      if (!db) return null;

      return new Promise<number | null>((resolve) => {
        try {
          const tx = db.transaction(OBJECT_STORE_NAME, 'readwrite');
          const store = tx.objectStore(OBJECT_STORE_NAME);
          const request = store.add({ appId, event });

          request.onsuccess = () => {
            const key = request.result;
            resolve(typeof key === 'number' ? key : null);
          };

          request.onerror = () => resolve(null);
          tx.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },

    async remove(ids: number[]): Promise<void> {
      if (ids.length === 0) return;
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
