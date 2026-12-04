/** Minimal promise wrapper around IndexedDB: one database, a few key-value stores. */
type Store = 'presets' | 'edits' | 'session' | 'layerImages';

const DB_NAME = 'rawit';
const STORES: readonly Store[] = ['presets', 'edits', 'session', 'layerImages'];
let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2); // version 2 added the layer pictures
    request.onupgradeneeded = () => {
      for (const store of STORES) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function run<T>(store: Store, mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const request = action(db.transaction(store, mode).objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const kvGet = <T>(store: Store, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key));
export const kvSet = (store: Store, key: string, value: unknown) => run(store, 'readwrite', (s) => s.put(value, key));
export const kvDelete = (store: Store, key: string) => run(store, 'readwrite', (s) => s.delete(key));
export const kvList = <T>(store: Store) => run<T[]>(store, 'readonly', (s) => s.getAll());
export const kvKeys = (store: Store) => run<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys());
