/*
 * DB: kleiner Wrapper um IndexedDB.
 * Store "dishes" (keyPath id) für Gerichte, Store "meta" für Einstellungen
 * (Beilagen-Liste, aktueller Vorschlag, …).
 */
(function (global) {
  'use strict';

  const NAME = 'essensplaner';
  const VERSION = 1;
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
      };
      req.onsuccess = () => resolve(req.result);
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

  async function getAllDishes() {
    const db = await open();
    return request(db.transaction('dishes').objectStore('dishes').getAll());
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
    const db = await open();
    const tx = db.transaction('dishes', 'readwrite');
    tx.objectStore('dishes').delete(id);
    return finished(tx);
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

  /** Ersetzt alle Daten in einer einzigen Transaktion (für Import und Zurücksetzen). */
  async function replaceAll(dishes, meta) {
    const db = await open();
    const tx = db.transaction(['dishes', 'meta'], 'readwrite');
    const ds = tx.objectStore('dishes');
    const ms = tx.objectStore('meta');
    ds.clear();
    ms.clear();
    for (const d of dishes) ds.put(d);
    for (const [k, v] of Object.entries(meta)) ms.put(v, k);
    return finished(tx);
  }

  global.DB = { open, getAllDishes, putDish, putDishes, deleteDish, getMeta, setMeta, replaceAll };
})(window);
