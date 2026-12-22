/*
 * DB: kleiner Wrapper um IndexedDB.
 * Store "dishes" (keyPath id) für Gerichte, Store "meta" für Einstellungen
 * (Beilagen-Liste, aktueller Vorschlag, …).
 * Ab Version 2 zusätzlich für die Synchronisierung:
 *   "outbox" – noch nicht übertragene Änderungen
 *   "shadow" – letzter bekannter Stand jedes Gerichts auf dem Server
 *   "events" – Koch-Markierungen als einzelne Ereignisse
 */
(function (global) {
  'use strict';

  const NAME = 'essensplaner';
  const VERSION = 2;
  // Diese Einträge in "meta" gehören zur Synchronisierung und bleiben bei Import/Zurücksetzen erhalten.
  const PRESERVED_META = ['sync', 'conflicts', 'backupBeforeSync', 'drawCount'];
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in global)) {
        reject(new Error('Dieser Browser unterstützt keine lokale Datenbank (IndexedDB).'));
        return;
      }
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('dishes')) db.createObjectStore('dishes', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('shadow')) db.createObjectStore('shadow', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('events')) {
          const ev = db.createObjectStore('events', { keyPath: 'id' });
          ev.createIndex('dishId', 'dishId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // Falls eine neuere Version in einem anderen Tab geöffnet wird: Verbindung freigeben.
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error('Die lokale Datenbank konnte nicht geöffnet werden.'));
    });
    return dbPromise;
  }

  function request(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function finished(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Speichern abgebrochen.'));
    });
  }

  /* ---------- allgemeine Helfer ---------- */

  async function get(store, key) {
    const db = await open();
    return request(db.transaction(store).objectStore(store).get(key));
  }

  async function getAll(store) {
    const db = await open();
    return request(db.transaction(store).objectStore(store).getAll());
  }

  async function count(store) {
    const db = await open();
    return request(db.transaction(store).objectStore(store).count());
  }

  async function put(store, value) {
    const db = await open();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    return finished(tx);
  }

  async function del(store, key) {
    const db = await open();
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    return finished(tx);
  }

  async function clear(stores) {
    const db = await open();
    const tx = db.transaction(stores, 'readwrite');
    for (const s of stores) tx.objectStore(s).clear();
    return finished(tx);
  }

  /* ---------- Gerichte & Einstellungen ---------- */

  async function getAllDishes() {
    return getAll('dishes');
  }

  async function putDishes(dishes) {
    const db = await open();
    const tx = db.transaction('dishes', 'readwrite');
    const store = tx.objectStore('dishes');
    for (const d of dishes) store.put(d);
    return finished(tx);
  }

  async function putDish(dish) {
    return putDishes([dish]);
  }

  async function deleteDish(id) {
    return del('dishes', id);
  }

  async function getMeta(key) {
    const db = await open();
    return request(db.transaction('meta').objectStore('meta').get(key));
  }

  async function setMeta(key, value) {
    const db = await open();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(value, key);
    return finished(tx);
  }

  /**
   * Ersetzt alle Gerichte und Einstellungen in einer einzigen Transaktion (für Import und Zurücksetzen).
   * Die Synchronisierungsdaten bleiben dabei erhalten.
   */
  async function replaceAll(dishes, meta) {
    const db = await open();
    const tx = db.transaction(['dishes', 'meta'], 'readwrite');
    const ds = tx.objectStore('dishes');
    const ms = tx.objectStore('meta');
    ds.clear();
    for (const d of dishes) ds.put(d);
    const cursorReq = ms.openCursor();
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        if (!PRESERVED_META.includes(cursor.key)) cursor.delete();
        cursor.continue();
      } else {
        for (const [k, v] of Object.entries(meta)) ms.put(v, k);
      }
    };
    return finished(tx);
  }

  /* ---------- Speicher für die Synchronisierung (Schnittstelle für SyncCore.Engine) ---------- */

  const syncStore = {
    getMeta, setMeta,
    getDish: (id) => get('dishes', id),
    putDish,
    deleteDish,
    allDishes: getAllDishes,
    getShadow: (id) => get('shadow', id),
    putShadow: (s) => put('shadow', s),
    deleteShadow: (id) => del('shadow', id),
    getOp: (id) => get('outbox', id),
    putOp: (op) => put('outbox', op),
    deleteOp: (id) => del('outbox', id),
    allOps: () => getAll('outbox'),
    countOps: () => count('outbox'),
    getEvent: (id) => get('events', id),
    putEvent: (e) => put('events', e),
    deleteEvent: (id) => del('events', id),
    async eventsByDish(dishId) {
      const db = await open();
      return request(db.transaction('events').objectStore('events').index('dishId').getAll(dishId));
    },
    clearSync: () => clear(['outbox', 'shadow', 'events']),
    clearDishes: () => clear(['dishes'])
  };

  global.DB = { open, getAllDishes, putDish, putDishes, deleteDish, getMeta, setMeta, replaceAll, syncStore };
})(window);
