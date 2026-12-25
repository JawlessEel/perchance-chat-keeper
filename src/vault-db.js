// Eviction-proof extension IndexedDB store (protected by "unlimitedStorage").
// Shared by background service worker, popup, and full Vault Studio page.

import {
  VAULT_DB_NAME,
  VAULT_DB_VERSION,
  isRuntimeGeneratorOrigin,
  sanitizeFrameUrl
} from './config.js';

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
  if (!isRuntimeGeneratorOrigin(origin, { includeEditorDrafts: false })) return;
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

  snapshot.frameUrl = sanitizeFrameUrl(snapshot.frameUrl || snapshot.origin);

  const mapped = await reqToPromise(slugStore.get(snapshot.origin));
  if (mapped) {
    if (!snapshot.generatorSlug && mapped.generatorSlug) snapshot.generatorSlug = mapped.generatorSlug;
    if (!snapshot.generatorTitle && mapped.generatorTitle) snapshot.generatorTitle = mapped.generatorTitle;
  }

  const prevOrigin = await reqToPromise(originsStore.get(snapshot.origin));
  if (prevOrigin && prevOrigin.latestHash === snapshot.contentHash) {
    // Update metadata / upgraded v1.1 summary without duplicating identical snapshot bytes
    prevOrigin.lastCheckedAt = snapshot.capturedAt;
    prevOrigin.persisted = Boolean(snapshot.persisted);
    if (snapshot.generatorSlug) prevOrigin.generatorSlug = snapshot.generatorSlug;
    if (snapshot.generatorTitle) prevOrigin.generatorTitle = snapshot.generatorTitle;
    if (snapshot.summary) prevOrigin.summary = snapshot.summary;
    originsStore.put(prevOrigin);

    if (prevOrigin.latestSnapshotId) {
      const existingSnap = await reqToPromise(snapsStore.get(prevOrigin.latestSnapshotId));
      if (existingSnap) {
        existingSnap.frameUrl = sanitizeFrameUrl(existingSnap.frameUrl || existingSnap.origin);
        if (snapshot.generatorSlug) existingSnap.generatorSlug = snapshot.generatorSlug;
        if (snapshot.generatorTitle) existingSnap.generatorTitle = snapshot.generatorTitle;
        if (snapshot.summary) existingSnap.summary = snapshot.summary;
        snapsStore.put(existingSnap);
      }
    }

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

/**
 * Removes non-runtime origins (such as `https://perchance.org` 56 MB editor drafts and
 * `upload.perchance.org` widget frames) from the Vault when `includeEditorDrafts` is false,
 * sanitizes stored `frameUrl` values, and upgrades `summary` using the latest DadChat/RPG inspector.
 */
export async function reconcileVaultOrigins({ includeEditorDrafts = false, summarizeFn = null } = {}) {
  const db = await openVaultDb();
  const readTx = db.transaction(['origins', 'snapshots'], 'readonly');
  const allOrigins = await reqToPromise(readTx.objectStore('origins').getAll());
  const allSnaps = await reqToPromise(readTx.objectStore('snapshots').getAll());

  const snapsByOrigin = new Map();
  for (const s of allSnaps) {
    if (!snapsByOrigin.has(s.origin)) snapsByOrigin.set(s.origin, []);
    snapsByOrigin.get(s.origin).push(s);
  }

  let prunedOrigins = 0;
  let upgradedSummaries = 0;
  const originsToDelete = [];
  const snapsToDelete = [];
  const originsToPut = [];
  const snapsToPut = [];

  for (const meta of allOrigins) {
    if (!isRuntimeGeneratorOrigin(meta.origin, { includeEditorDrafts })) {
      originsToDelete.push(meta.origin);
      for (const s of snapsByOrigin.get(meta.origin) || []) {
        snapsToDelete.push(s.id);
      }
      prunedOrigins += 1;
      continue;
    }

    const originSnaps = (snapsByOrigin.get(meta.origin) || []).sort(
      (a, b) => (b.capturedAtMs || 0) - (a.capturedAtMs || 0)
    );
    for (const s of originSnaps) {
      let changed = false;
      const cleanUrl = sanitizeFrameUrl(s.frameUrl || s.origin);
      if (s.frameUrl !== cleanUrl) {
        s.frameUrl = cleanUrl;
        changed = true;
      }
      if (summarizeFn && (!s.summary || s.summary.isDadChat === undefined)) {
        s.summary = summarizeFn(s);
        changed = true;
      }
      if (changed) snapsToPut.push(s);
    }

    const latest = originSnaps[0];
    if (latest && summarizeFn && (!meta.summary || meta.summary.isDadChat === undefined)) {
      meta.summary = latest.summary || summarizeFn(latest);
      if (!meta.generatorSlug && meta.summary.inferredSlug) {
        meta.generatorSlug = meta.summary.inferredSlug;
      }
      originsToPut.push(meta);
      upgradedSummaries += 1;
    }
  }

  // Also catch any orphan non-runtime snapshots
  for (const s of allSnaps) {
    if (!isRuntimeGeneratorOrigin(s.origin, { includeEditorDrafts }) && !snapsToDelete.includes(s.id)) {
      snapsToDelete.push(s.id);
    }
  }

  if (originsToDelete.length || snapsToDelete.length || originsToPut.length || snapsToPut.length) {
    const writeTx = db.transaction(['origins', 'snapshots'], 'readwrite');
    const oStore = writeTx.objectStore('origins');
    const sStore = writeTx.objectStore('snapshots');
    for (const o of originsToDelete) oStore.delete(o);
    for (const id of snapsToDelete) sStore.delete(id);
    for (const o of originsToPut) oStore.put(o);
    for (const s of snapsToPut) sStore.put(s);
    await txDone(writeTx);
  }

  return { prunedOrigins, upgradedSummaries };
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
