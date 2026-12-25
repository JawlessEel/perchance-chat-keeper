// Eviction-proof extension IndexedDB store (protected by "unlimitedStorage").
// Shared by background service worker, popup, and full Vault Studio page.

import { VAULT_DB_NAME, VAULT_DB_VERSION } from './config.js';

let dbPromise = null;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
  });
}

export function openVaultDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('origins')) {
        db.createObjectStore('origins', { keyPath: 'origin' });
      }
      if (!db.objectStoreNames.contains('snapshots')) {
        const s = db.createObjectStore('snapshots', { keyPath: 'id' });
        s.createIndex('byOrigin', 'origin', { unique: false });
        s.createIndex('byCapturedAt', 'capturedAtMs', { unique: false });
      }
      if (!db.objectStoreNames.contains('handles')) {
        db.createObjectStore('handles', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('slugMap')) {
        db.createObjectStore('slugMap', { keyPath: 'origin' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open PerchanceChatKeeperVault'));
    };
  });
  return dbPromise;
}

export async function saveSlugMapping(origin, generatorSlug, generatorTitle = '') {
  if (!origin || !generatorSlug) return;
  const db = await openVaultDb();
  const tx = db.transaction(['slugMap', 'origins'], 'readwrite');
  const mapStore = tx.objectStore('slugMap');
  const origStore = tx.objectStore('origins');
  const existing = await reqToPromise(mapStore.get(origin));
  const record = {
    origin,
    generatorSlug,
    generatorTitle: generatorTitle || (existing && existing.generatorTitle) || '',
    updatedAt: new Date().toISOString()
  };
  mapStore.put(record);
  const origMeta = await reqToPromise(origStore.get(origin));
  if (origMeta) {
    origMeta.generatorSlug = generatorSlug;
    if (generatorTitle) origMeta.generatorTitle = generatorTitle;
    origStore.put(origMeta);
  }
  await txDone(tx);
}

export async function getSlugMapping(origin) {
  const db = await openVaultDb();
  const tx = db.transaction('slugMap', 'readonly');
  return reqToPromise(tx.objectStore('slugMap').get(origin));
}

export async function saveSyncDirHandle(dirHandle) {
  const db = await openVaultDb();
  const tx = db.transaction('handles', 'readwrite');
  tx.objectStore('handles').put({
    key: 'syncDir',
    name: dirHandle ? dirHandle.name : '',
    handle: dirHandle,
    savedAt: new Date().toISOString()
  });
  await txDone(tx);
}

export async function getSyncDirRecord() {
  const db = await openVaultDb();
  const tx = db.transaction('handles', 'readonly');
  return reqToPromise(tx.objectStore('handles').get('syncDir'));
}

export async function clearSyncDirHandle() {
  const db = await openVaultDb();
  const tx = db.transaction('handles', 'readwrite');
  tx.objectStore('handles').delete('syncDir');
  await txDone(tx);
}

export async function storeSnapshotInVault(snapshot, { keepVersions = 10 } = {}) {
  const db = await openVaultDb();
  const tx = db.transaction(['origins', 'snapshots', 'slugMap'], 'readwrite');
  const originsStore = tx.objectStore('origins');
  const snapsStore = tx.objectStore('snapshots');
  const slugStore = tx.objectStore('slugMap');

  const mapped = await reqToPromise(slugStore.get(snapshot.origin));
  if (mapped) {
    if (!snapshot.generatorSlug && mapped.generatorSlug) snapshot.generatorSlug = mapped.generatorSlug;
    if (!snapshot.generatorTitle && mapped.generatorTitle) snapshot.generatorTitle = mapped.generatorTitle;
  }

  const prevOrigin = await reqToPromise(originsStore.get(snapshot.origin));
  if (prevOrigin && prevOrigin.latestHash === snapshot.contentHash) {
    // Update lastCheckedAt / persisted state without duplicating identical snapshot bytes
    prevOrigin.lastCheckedAt = snapshot.capturedAt;
    prevOrigin.persisted = Boolean(snapshot.persisted);
    if (snapshot.generatorSlug) prevOrigin.generatorSlug = snapshot.generatorSlug;
    if (snapshot.generatorTitle) prevOrigin.generatorTitle = snapshot.generatorTitle;
    originsStore.put(prevOrigin);
    await txDone(tx);
    return { stored: false, deduplicated: true, snapshotId: prevOrigin.latestSnapshotId, originMeta: prevOrigin };
  }

  const capturedAtMs = Date.parse(snapshot.capturedAt) || Date.now();
  const sha8 = String(snapshot.contentHash || 'nohash').slice(0, 8);
  const snapshotId = `${snapshot.origin}::${capturedAtMs}::${sha8}`;
  const approxBytes = JSON.stringify(snapshot).length;

  const snapRecord = {
    ...snapshot,
    id: snapshotId,
    capturedAtMs,
    approxBytes,
    diskSyncedAt: null
  };
  snapsStore.put(snapRecord);

  // Prune older snapshots beyond keepVersions for this origin
  const idx = snapsStore.index('byOrigin');
  const allForOrigin = await reqToPromise(idx.getAll(snapshot.origin));
  allForOrigin.sort((a, b) => (b.capturedAtMs || 0) - (a.capturedAtMs || 0));
  const kept = allForOrigin.slice(0, Math.max(1, keepVersions));
  const toDelete = allForOrigin.slice(Math.max(1, keepVersions));
  for (const old of toDelete) {
    snapsStore.delete(old.id);
  }

  const originMeta = {
    origin: snapshot.origin,
    generatorSlug: snapshot.generatorSlug || (prevOrigin && prevOrigin.generatorSlug) || '',
    generatorTitle: snapshot.generatorTitle || (prevOrigin && prevOrigin.generatorTitle) || '',
    latestSnapshotId: snapshotId,
    latestHash: snapshot.contentHash,
    latestCapturedAt: snapshot.capturedAt,
    lastCheckedAt: snapshot.capturedAt,
    lastDiskSyncedHash: prevOrigin ? prevOrigin.lastDiskSyncedHash || null : null,
    lastDiskSyncedAt: prevOrigin ? prevOrigin.lastDiskSyncedAt || null : null,
    persisted: Boolean(snapshot.persisted),
    approxBytes,
    versionCount: kept.length,
    summary: snapshot.summary || {}
  };
  originsStore.put(originMeta);

  await txDone(tx);
  return { stored: true, deduplicated: false, snapshotId, snapshot: snapRecord, originMeta };
}

export async function markOriginDiskSynced(origin, snapshotId, contentHash) {
  const db = await openVaultDb();
  const tx = db.transaction(['origins', 'snapshots'], 'readwrite');
  const now = new Date().toISOString();
  const orig = await reqToPromise(tx.objectStore('origins').get(origin));
  if (orig) {
    orig.lastDiskSyncedHash = contentHash;
    orig.lastDiskSyncedAt = now;
    tx.objectStore('origins').put(orig);
  }
  if (snapshotId) {
    const snap = await reqToPromise(tx.objectStore('snapshots').get(snapshotId));
    if (snap) {
      snap.diskSyncedAt = now;
      tx.objectStore('snapshots').put(snap);
    }
  }
  await txDone(tx);
}

export async function listVaultOrigins() {
  const db = await openVaultDb();
  const tx = db.transaction('origins', 'readonly');
  const all = await reqToPromise(tx.objectStore('origins').getAll());
  return all.sort((a, b) => String(b.latestCapturedAt || '').localeCompare(String(a.latestCapturedAt || '')));
}

export async function listSnapshotsForOrigin(origin) {
  const db = await openVaultDb();
  const tx = db.transaction('snapshots', 'readonly');
  const all = await reqToPromise(tx.objectStore('snapshots').index('byOrigin').getAll(origin));
  return all.sort((a, b) => (b.capturedAtMs || 0) - (a.capturedAtMs || 0));
}

export async function getSnapshotById(id) {
  const db = await openVaultDb();
  const tx = db.transaction('snapshots', 'readonly');
  return reqToPromise(tx.objectStore('snapshots').get(id));
}

export async function getLatestSnapshotForOrigin(origin) {
  const snaps = await listSnapshotsForOrigin(origin);
  return snaps[0] || null;
}

export async function deleteOriginFromVault(origin) {
  const db = await openVaultDb();
  const tx = db.transaction(['origins', 'snapshots'], 'readwrite');
  tx.objectStore('origins').delete(origin);
  const snaps = await reqToPromise(tx.objectStore('snapshots').index('byOrigin').getAllKeys(origin));
  for (const key of snaps) tx.objectStore('snapshots').delete(key);
  await txDone(tx);
}
