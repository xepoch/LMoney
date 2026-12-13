/**
 * L Money — Unified Local IndexedDB Storage Engine (db.js)
 * Enforces a uniform 7-day working session retention policy across ALL devices
 * (mobile & desktop) so behavior is 100% predictable with zero server storage.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'LMoneyLedgerDB';
  const DB_VERSION = 1;
  const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

  const STORES = {
    TRANSACTIONS: 'transactions',
    WIDGETS: 'widgets',
    BATCHES: 'batches',
    META: 'meta'
  };

  let dbInstance = null;
  let memoryFallback = false;
  const mem = {
    transactions: new Map(),
    widgets: new Map(),
    batches: new Map(),
    meta: new Map()
  };

  function openDB() {
    if (dbInstance) return Promise.resolve(dbInstance);
    if (!global.indexedDB) {
      memoryFallback = true;
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      let settled = false;
      const fallback = () => {
        if (settled) return;
        settled = true;
        memoryFallback = true;
        resolve(null);
      };
      const timer = setTimeout(fallback, 600);
      try {
        const req = global.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(STORES.TRANSACTIONS)) {
            const txStore = db.createObjectStore(STORES.TRANSACTIONS, { keyPath: 'id' });
            txStore.createIndex('date', 'date', { unique: false });
            txStore.createIndex('account', 'account', { unique: false });
            txStore.createIndex('batch_id', 'batch_id', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORES.WIDGETS)) {
            db.createObjectStore(STORES.WIDGETS, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORES.BATCHES)) {
            db.createObjectStore(STORES.BATCHES, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(STORES.META)) {
            db.createObjectStore(STORES.META, { keyPath: 'key' });
          }
        };
        req.onsuccess = (ev) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          dbInstance = ev.target.result;
          resolve(dbInstance);
        };
        req.onerror = () => { clearTimeout(timer); fallback(); };
        req.onblocked = () => { clearTimeout(timer); fallback(); };
      } catch (_) {
        clearTimeout(timer);
        fallback();
      }
    });
  }

  function runTx(storeName, mode, fn) {
    if (memoryFallback || !dbInstance) {
      return Promise.resolve(fn(null));
    }
    return new Promise((resolve, reject) => {
      const tx = dbInstance.transaction([storeName], mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = fn(store);
      } catch (err) {
        reject(err);
        return;
      }
      if (result && typeof result.onsuccess !== 'undefined') {
        result.onsuccess = () => resolve(result.result);
        result.onerror = () => reject(result.error);
      } else {
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
      }
    });
  }

  async function getMeta(key) {
    await openDB();
    if (memoryFallback) return mem.meta.get(key) || null;
    const rec = await runTx(STORES.META, 'readonly', (s) => s.get(key));
    return rec ? rec.value : null;
  }

  async function setMeta(key, value) {
    await openDB();
    if (memoryFallback) {
      mem.meta.set(key, value);
      return;
    }
    await runTx(STORES.META, 'readwrite', (s) => s.put({ key, value }));
  }

  async function getAll(storeName) {
    await openDB();
    if (memoryFallback) return Array.from(mem[storeName].values());
    return runTx(storeName, 'readonly', (s) => s.getAll());
  }

  async function putMany(storeName, items) {
    await openDB();
    if (!items || !items.length) return;
    if (memoryFallback) {
      items.forEach((it) => mem[storeName].set(it.id, it));
      return;
    }
    return new Promise((resolve, reject) => {
      const tx = dbInstance.transaction([storeName], 'readwrite');
      const store = tx.objectStore(storeName);
      items.forEach((it) => store.put(it));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteOne(storeName, id) {
    await openDB();
    if (memoryFallback) {
      mem[storeName].delete(id);
      return;
    }
    await runTx(storeName, 'readwrite', (s) => s.delete(id));
  }

  async function clearStore(storeName) {
    await openDB();
    if (memoryFallback) {
      mem[storeName].clear();
      return;
    }
    await runTx(storeName, 'readwrite', (s) => s.clear());
  }

  async function initSession() {
    await openDB();
    const now = Date.now();
    let session = await getMeta('session');

    // Enforce the uniform 7-day working session expiration on ALL devices
    if (session && session.expiresAt && now > session.expiresAt) {
      await wipeAll();
      return {
        expired: true,
        session: await ensureSessionMeta(now, false)
      };
    }

    if (!session) {
      session = await ensureSessionMeta(now, false);
    } else {
      session.lastSeenAt = now;
      await setMeta('session', session);
    }

    return { expired: false, session };
  }

  async function ensureSessionMeta(now = Date.now(), hasUnsavedChanges = false) {
    const session = {
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + SESSION_TTL_MS,
      lastExportedAt: null,
      hasUnsavedChanges
    };
    await setMeta('session', session);
    return session;
  }

  async function markDirty() {
    const now = Date.now();
    let session = (await getMeta('session')) || (await ensureSessionMeta(now, true));
    session.lastSeenAt = now;
    session.expiresAt = now + SESSION_TTL_MS;
    session.hasUnsavedChanges = true;
    await setMeta('session', session);
    return session;
  }

  async function markExported() {
    const now = Date.now();
    let session = (await getMeta('session')) || (await ensureSessionMeta(now, false));
    session.lastExportedAt = now;
    session.hasUnsavedChanges = false;
    await setMeta('session', session);
    return session;
  }

  async function getSessionStatus() {
    const session = (await getMeta('session')) || (await ensureSessionMeta());
    const remainingMs = Math.max(0, (session.expiresAt || Date.now()) - Date.now());
    const days = Math.floor(remainingMs / (24 * 60 * 60 * 1000));
    const hours = Math.floor((remainingMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
    return {
      ...session,
      remainingMs,
      remainingLabel: `${days}d ${hours}h left`,
      storageMode: memoryFallback ? 'RAM-only' : 'IndexedDB (7-day)'
    };
  }

  async function loadAllData() {
    const [transactions, widgets, batches, session] = await Promise.all([
      getAll(STORES.TRANSACTIONS),
      getAll(STORES.WIDGETS),
      getAll(STORES.BATCHES),
      getSessionStatus()
    ]);
    widgets.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    batches.sort((a, b) => (b.importedAt || '').localeCompare(a.importedAt || ''));
    return { transactions, widgets, batches, session };
  }

  async function addTransactions(rows, batchInfo) {
    if (!rows.length) return;
    await putMany(STORES.TRANSACTIONS, rows);
    if (batchInfo) {
      await putMany(STORES.BATCHES, [batchInfo]);
    }
    await markDirty();
  }

  async function undoBatch(batchId) {
    const all = await getAll(STORES.TRANSACTIONS);
    const toRemove = all.filter((t) => t.batch_id === batchId);
    if (memoryFallback) {
      toRemove.forEach((t) => mem.transactions.delete(t.id));
    } else if (toRemove.length) {
      await new Promise((resolve, reject) => {
        const tx = dbInstance.transaction([STORES.TRANSACTIONS], 'readwrite');
        const store = tx.objectStore(STORES.TRANSACTIONS);
        toRemove.forEach((t) => store.delete(t.id));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    await deleteOne(STORES.BATCHES, batchId);
    await markDirty();
    return toRemove.length;
  }

  async function saveWidget(widget) {
    await putMany(STORES.WIDGETS, [widget]);
    await markDirty();
  }

  async function saveAllWidgets(widgets) {
    await clearStore(STORES.WIDGETS);
    await putMany(STORES.WIDGETS, widgets);
    await markDirty();
  }

  async function deleteWidget(id) {
    await deleteOne(STORES.WIDGETS, id);
    await markDirty();
  }

  async function replaceLedger({ transactions = [], widgets = null, batches = [] }) {
    await clearStore(STORES.TRANSACTIONS);
    await clearStore(STORES.BATCHES);
    if (transactions.length) await putMany(STORES.TRANSACTIONS, transactions);
    if (batches.length) await putMany(STORES.BATCHES, batches);
    if (Array.isArray(widgets)) {
      await clearStore(STORES.WIDGETS);
      if (widgets.length) await putMany(STORES.WIDGETS, widgets);
    }
    await markDirty();
  }

  async function wipeAll() {
    await Promise.all([
      clearStore(STORES.TRANSACTIONS),
      clearStore(STORES.WIDGETS),
      clearStore(STORES.BATCHES),
      clearStore(STORES.META)
    ]);
    await ensureSessionMeta(Date.now(), false);
  }

  global.LMoneyDB = {
    SESSION_TTL_MS,
    initSession,
    getSessionStatus,
    loadAllData,
    addTransactions,
    undoBatch,
    saveWidget,
    saveAllWidgets,
    deleteWidget,
    replaceLedger,
    markExported,
    wipeAll
  };
})(window);
