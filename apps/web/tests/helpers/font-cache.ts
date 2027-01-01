/**
 * The curated fonts' download cache and CDN as the font loader meets them: a
 * minimal IndexedDB (the loader only opens one store and gets, lists, puts and
 * deletes keys) and a `fetch` that answers every face and records what was asked.
 */
export function installFontCache() {
  const cached = new Map<IDBValidKey, ArrayBuffer>();
  const fetched: string[] = [];
  let refusedOpens = 0;

  function answer<T>(result: () => T) {
    const request = {} as { result?: T; onsuccess?: () => void };
    queueMicrotask(() => {
      request.result = result();
      request.onsuccess?.();
    });
    return request;
  }
  function refuse() {
    const request = {} as { error?: DOMException; onerror?: () => void };
    queueMicrotask(() => {
      request.error = new DOMException("The cache is unavailable", "UnknownError");
      request.onerror?.();
    });
    return request;
  }
  const database = {
    transaction() {
      const transaction = { oncomplete: undefined as (() => void) | undefined };
      return Object.assign(transaction, {
        objectStore: () => ({
          get: (key: IDBValidKey) => answer(() => cached.get(key)),
          getAllKeys: () => answer(() => [...cached.keys()]),
          put(value: ArrayBuffer, key: IDBValidKey) {
            cached.set(key, value);
            queueMicrotask(() => transaction.oncomplete?.());
          },
          delete(key: IDBValidKey) {
            cached.delete(key);
            queueMicrotask(() => transaction.oncomplete?.());
          },
        }),
      });
    },
  };
  const originals = { indexedDB: globalThis.indexedDB, fetch: globalThis.fetch };
  Object.assign(globalThis, {
    indexedDB: { open: () => (refusedOpens-- > 0 ? refuse() : answer(() => database)) },
    fetch: (url: string) => {
      fetched.push(url);
      return Promise.resolve(new Response(new ArrayBuffer(4)));
    },
  });
  return {
    /** The faces stored on this device, by their address. */
    cached,
    /** The addresses downloaded. */
    fetched,
    /** Refuses the next `count` opens (a store briefly unavailable). */
    refuseOpens(count: number) {
      refusedOpens = count;
    },
    restore: () => Object.assign(globalThis, originals),
  };
}
