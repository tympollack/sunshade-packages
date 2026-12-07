import type { AnalyticsEvent } from '../index';

export interface FakeRecord {
  id: number;
  appId: string;
  event: AnalyticsEvent;
  leaseOwner?: string | null;
  leaseExpiresAt?: number;
}

export interface FakeIndexedDbOptions {
  holdOnAdd?: boolean;
}

export function createFakeIndexedDb(
  initialRecords: FakeRecord[] = [],
  options: FakeIndexedDbOptions = {}
) {
  const stores = new Map<string, { records: FakeRecord[]; nextId: number }>();
  const heldCompletions: Array<() => void> = [];
  let holdOnAdd = Boolean(options.holdOnAdd);

  function getBucket(name: string) {
    let bucket = stores.get(name);
    if (!bucket) {
      const cloned = initialRecords.map((r) => ({ ...r, event: structuredClone(r.event) }));
      const maxId = cloned.reduce((acc, r) => Math.max(acc, r.id), 0);
      bucket = { records: cloned, nextId: maxId + 1 };
      stores.set(name, bucket);
    }
    return bucket;
  }

  function createTransaction(bucket: { records: FakeRecord[]; nextId: number }, indexNames: Set<string>) {
    let pendingOps = 0;
    let held = false;

    const tx: Record<string, unknown> = {
      oncomplete: null,
      onerror: null,
      onabort: null,
      objectStore: () => storeApi,
    };

    function maybeComplete() {
      if (pendingOps === 0 && !held && typeof tx.oncomplete === 'function') {
        (tx.oncomplete as () => void)();
      }
    }

    function scheduleOp<T>(executor: () => T, isAdd = false) {
      pendingOps += 1;
      const req: Record<string, unknown> = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        try {
          req.result = executor();
          if (isAdd && holdOnAdd) {
            held = true;
            heldCompletions.push(() => {
              held = false;
              maybeComplete();
            });
          }
          if (typeof req.onsuccess === 'function') {
            (req.onsuccess as (ev: unknown) => void)({ target: req });
          }
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') {
            (req.onerror as (ev: unknown) => void)({ target: req });
          }
        } finally {
          pendingOps -= 1;
          maybeComplete();
        }
      });
      return req;
    }

    const storeApi = {
      indexNames: { contains: (n: string) => indexNames.has(n) },
      createIndex: (idx: string) => indexNames.add(idx),
      add: (value: Omit<FakeRecord, 'id'>) =>
        scheduleOp(() => {
          const id = bucket.nextId++;
          bucket.records.push({
            id,
            appId: value.appId,
            event: structuredClone(value.event),
            leaseOwner: value.leaseOwner ?? null,
            leaseExpiresAt: value.leaseExpiresAt ?? 0,
          });
          return id;
        }, true),
      put: (value: FakeRecord) =>
        scheduleOp(() => {
          const idx = bucket.records.findIndex((r) => r.id === value.id);
          const copy: FakeRecord = {
            ...value,
            event: structuredClone(value.event),
          };
          if (idx === -1) {
            bucket.records.push(copy);
          } else {
            bucket.records[idx] = copy;
          }
          return value.id;
        }),
      delete: (id: number) =>
        scheduleOp(() => {
          const idx = bucket.records.findIndex((r) => r.id === id);
          if (idx !== -1) bucket.records.splice(idx, 1);
          return undefined;
        }),
      index: () => ({
        getAll: (range?: { onlyValue?: string }) =>
          scheduleOp(() => {
            const list = range?.onlyValue
              ? bucket.records.filter((r) => r.appId === range.onlyValue)
              : bucket.records;
            return list.map((r) => ({ ...r, event: structuredClone(r.event) }));
          }),
      }),
    };

    return tx;
  }

  const factory = {
    open(name: string) {
      const bucket = getBucket(name);
      const indexNames = new Set(['by_appId']);
      const objectStoreNames = new Set(['events']);

      const db = {
        objectStoreNames: { contains: (n: string) => objectStoreNames.has(n) },
        createObjectStore: () => ({
          indexNames: { contains: (n: string) => indexNames.has(n) },
          createIndex: (idx: string) => indexNames.add(idx),
        }),
        close: () => {},
        onclose: null as (() => void) | null,
        onversionchange: null as (() => void) | null,
        transaction: () => createTransaction(bucket, indexNames),
      };

      const openReq: Record<string, unknown> = {
        result: db,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
        transaction: createTransaction(bucket, indexNames),
      };

      queueMicrotask(() => {
        if (typeof openReq.onupgradeneeded === 'function') {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === 'function') {
          (openReq.onsuccess as () => void)();
        }
      });

      return openReq;
    },
  };

  return {
    factory,
    getBucket,
    setHoldOnAdd: (next: boolean) => {
      holdOnAdd = next;
    },
    flushHeldTransactions: () => {
      while (heldCompletions.length > 0) {
        heldCompletions.shift()?.();
      }
    },
    heldCount: () => heldCompletions.length,
  };
}
