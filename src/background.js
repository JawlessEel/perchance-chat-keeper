// MV3 Service Worker for Perchance Chat Keeper.
// Coordinates storage-lock persistence, deduplicated Vault saves, automatic disk-folder sync,
// active tab capture/restore, and sequential Bulk Origin Rescue across existing Chrome origins.

import {
  ALARM_AUTO_BACKUP,
  isRuntimeGeneratorOrigin,
  normalizeSettings,
  sanitizeFrameUrl
} from './config.js';
import { computeContentHash, summarizeSnapshot } from './codec.js';
import {
  getLatestSnapshotForOrigin,
  getSyncDirRecord,
  listVaultOrigins,
  markOriginDiskSynced,
  reconcileVaultOrigins,
  saveSlugMapping,
  storeSnapshotInVault
} from './vault-db.js';
import { queryFolderAccess, syncSnapshotToFolder } from './folder-sync.js';

async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return normalizeSettings(stored.settings);
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = normalizeSettings({ ...current, ...partial });
  await chrome.storage.local.set({ settings: next });
  await configureAlarm(next);
  await reconcileVaultOrigins({
    includeEditorDrafts: next.includeEditorDrafts,
    summarizeFn: summarizeSnapshot
  });
  return next;
}

async function configureAlarm(settings) {
  await chrome.alarms.clear(ALARM_AUTO_BACKUP);
  if (settings.autoBackupEnabled) {
    chrome.alarms.create(ALARM_AUTO_BACKUP, {
      periodInMinutes: settings.autoBackupMinutes
    });
  }
}

async function updateBadge(status, text = '') {
  try {
    if (status === 'need-perm') {
      await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
      await chrome.action.setBadgeText({ text: 'SYNC' });
    } else if (status === 'ok') {
      await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
      await chrome.action.setBadgeText({ text });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch { /* ignore */ }
}

function parseTopTabSlugAndTitle(tab) {
  if (!tab || !tab.url) return { slug: '', title: '' };
  try {
    const u = new URL(tab.url);
    const host = u.hostname.toLowerCase();
    if (host !== 'perchance.org' && host !== 'www.perchance.org') return { slug: '', title: '' };
    const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
    if (!seg || seg === 'hub' || seg === 'generators' || seg === 'embed' || seg.endsWith('.html')) {
      return { slug: '', title: '' };
    }
    const title = String(tab.title || '').replace(/\s*[―—|-]\s*Perchance.*$/i, '').trim();
    return { slug: seg, title };
  } catch {
    return { slug: '', title: '' };
  }
}

export async function ingestRawSnapshot(rawSnapshot, settingsOverride = null) {
  if (!rawSnapshot || !rawSnapshot.origin) {
    return { ok: false, reason: 'empty-snapshot' };
  }

  const settings = settingsOverride || (await getSettings());
  if (!isRuntimeGeneratorOrigin(rawSnapshot.origin, { includeEditorDrafts: settings.includeEditorDrafts })) {
    return { ok: true, empty: true, skippedNonRuntime: true, origin: rawSnapshot.origin };
  }

  const hasDbs = Array.isArray(rawSnapshot.databases) && rawSnapshot.databases.length > 0;
  const hasLs = rawSnapshot.localStorage && Object.keys(rawSnapshot.localStorage).length > 0;
  if (!hasDbs && !hasLs) {
    return { ok: true, empty: true, origin: rawSnapshot.origin };
  }

  const summary = summarizeSnapshot(rawSnapshot);
  const contentHash = await computeContentHash(rawSnapshot);

  const enriched = {
    ...rawSnapshot,
    frameUrl: sanitizeFrameUrl(rawSnapshot.frameUrl || rawSnapshot.origin),
    generatorSlug: rawSnapshot.generatorSlug || summary.inferredSlug || '',
    contentHash,
    summary
  };

  const vaultRes = await storeSnapshotInVault(enriched, {
    keepVersions: settings.keepVersionsPerOrigin
  });

  // Attempt automatic disk/cloud folder sync if user configured a folder
  let diskRes = { synced: false, reason: 'no-folder' };
  const dirRec = await getSyncDirRecord();
  if (dirRec && dirRec.handle) {
    try {
      const snapToSync = vaultRes.snapshot || (await getLatestSnapshotForOrigin(enriched.origin)) || enriched;
      diskRes = await syncSnapshotToFolder(dirRec.handle, snapToSync, {
        redactSecretsOnDisk: settings.redactSecretsOnDisk,
        requestPermission: false
      });
      if (diskRes.synced) {
        await markOriginDiskSynced(enriched.origin, vaultRes.snapshotId, contentHash);
        await updateBadge('clear');
      } else if (diskRes.reason && diskRes.reason.startsWith('permission-')) {
        await updateBadge('need-perm');
      }
    } catch (err) {
      diskRes = { synced: false, reason: String(err && err.message ? err.message : err) };
    }
  }

  return {
    ok: true,
    empty: false,
    origin: enriched.origin,
    contentHash,
    summary,
    storedInVault: vaultRes.stored,
    deduplicated: vaultRes.deduplicated,
    diskSync: diskRes
  };
}

async function requestTabFramesPush(tabId, options = {}, timeoutMs = 8000) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const parentInfo = parseTopTabSlugAndTitle(tab);

  return new Promise((resolve) => {
    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const collected = [];
    let settled = false;
    let quietTimer = null;

    function finish() {
      if (settled) return;
      settled = true;
      chrome.runtime.onMessage.removeListener(onFrameReply);
      clearTimeout(hardTimer);
      if (quietTimer) clearTimeout(quietTimer);
      resolve(collected);
    }

    function onFrameReply(msg, sender) {
      if (!msg || msg.type !== 'PCK_FRAME_CAPTURE_PUSH' || msg.requestId !== requestId) return;
      if (sender && sender.tab && sender.tab.id === tabId && msg.snapshot) {
        const snap = msg.snapshot;
        if (
          parentInfo.slug &&
          isRuntimeGeneratorOrigin(snap.origin, { includeEditorDrafts: false })
        ) {
          if (!snap.generatorSlug) snap.generatorSlug = parentInfo.slug;
          if (!snap.generatorTitle && parentInfo.title) snap.generatorTitle = parentInfo.title;
          saveSlugMapping(snap.origin, snap.generatorSlug, snap.generatorTitle).catch(() => {});
        }
        collected.push(snap);
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, 650);
      }
    }

    chrome.runtime.onMessage.addListener(onFrameReply);
    const hardTimer = setTimeout(finish, timeoutMs);

    chrome.tabs.sendMessage(tabId, {
      type: 'PCK_BROADCAST_CAPTURE',
      requestId,
      options
    }).catch(() => {
      setTimeout(finish, 200);
    });
  });
}

async function backupOpenPerchanceTabs(options = {}) {
  const settings = await getSettings();
  const tabs = await chrome.tabs.query({
    url: ['https://perchance.org/*', 'https://*.perchance.org/*']
  });
  const results = [];
  for (const tab of tabs) {
    if (!tab.id) continue;
    const snaps = await requestTabFramesPush(tab.id, {
      blobMode: options.blobMode || settings.blobMode,
      maxBlobBytes: settings.maxAutoBlobBytes,
      requestPersist: settings.autoPersistLock,
      includeEditorDrafts: settings.includeEditorDrafts
    });
    for (const snap of snaps) {
      const res = await ingestRawSnapshot(snap, settings);
      results.push(res);
    }
  }
  return results;
}

export async function flushUnsyncedVaultToDisk() {
  const settings = await getSettings();
  await reconcileVaultOrigins({
    includeEditorDrafts: settings.includeEditorDrafts,
    summarizeFn: summarizeSnapshot
  });
  const dirRec = await getSyncDirRecord();
  if (!dirRec || !dirRec.handle) return { ok: false, reason: 'no-folder' };
  const perm = await queryFolderAccess(dirRec.handle, false);
  if (perm !== 'granted') return { ok: false, reason: `permission-${perm}` };

  const origins = await listVaultOrigins();
  let written = 0;
  let skipped = 0;
  for (const meta of origins) {
    const latest = await getLatestSnapshotForOrigin(meta.origin);
    if (!latest) continue;
    const res = await syncSnapshotToFolder(dirRec.handle, latest, {
      redactSecretsOnDisk: settings.redactSecretsOnDisk,
      requestPermission: false
    });
    if (res.synced) {
      await markOriginDiskSynced(meta.origin, latest.id, latest.contentHash);
      if (res.deduplicated) skipped += 1;
      else written += 1;
    }
  }
  await updateBadge('clear');
  return { ok: true, written, skipped, total: origins.length };
}

async function bootMaintenance() {
  try {
    const settings = await getSettings();
    await configureAlarm(settings);
    await reconcileVaultOrigins({
      includeEditorDrafts: settings.includeEditorDrafts,
      summarizeFn: summarizeSnapshot
    });
    const dirRec = await getSyncDirRecord();
    if (dirRec && dirRec.handle) {
      const perm = await queryFolderAccess(dirRec.handle, false);
      if (perm !== 'granted') await updateBadge('need-perm');
    }
  } catch { /* ignore */ }
}

// Run immediately on service-worker wake/reload so existing Vault records upgrade & prune right away
bootMaintenance();

chrome.runtime.onInstalled.addListener(() => {
  bootMaintenance();
});

chrome.runtime.onStartup.addListener(() => {
  bootMaintenance();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_AUTO_BACKUP) {
    const settings = await getSettings();
    if (settings.autoBackupEnabled) {
      await backupOpenPerchanceTabs();
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'PCK_MAP_ORIGIN') {
    saveSlugMapping(msg.origin, msg.generatorSlug, msg.generatorTitle)
      .then(() => sendResponse({ ok: true }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'PCK_RECONCILE_VAULT') {
    getSettings()
      .then(s => reconcileVaultOrigins({ includeEditorDrafts: s.includeEditorDrafts, summarizeFn: summarizeSnapshot }))
      .then(res => sendResponse({ ok: true, ...res }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'PCK_AUTO_SNAPSHOT') {
    getSettings().then(async (settings) => {
      if (!settings.autoBackupEnabled && msg.reason !== 'manual') {
        sendResponse({ ok: true, skipped: true });
        return;
      }
      if (sender && sender.tab && msg.snapshot && !msg.snapshot.generatorSlug) {
        const parentInfo = parseTopTabSlugAndTitle(sender.tab);
        if (parentInfo.slug && isRuntimeGeneratorOrigin(msg.snapshot.origin, { includeEditorDrafts: false })) {
          msg.snapshot.generatorSlug = parentInfo.slug;
          if (!msg.snapshot.generatorTitle && parentInfo.title) {
            msg.snapshot.generatorTitle = parentInfo.title;
          }
        }
      }
      const res = await ingestRawSnapshot(msg.snapshot, settings);
      sendResponse(res);
    }).catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'PCK_GET_SETTINGS') {
    getSettings().then(settings => sendResponse({ ok: true, settings }));
    return true;
  }

  if (msg.type === 'PCK_SAVE_SETTINGS') {
    saveSettings(msg.settings || {})
      .then(settings => sendResponse({ ok: true, settings }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'PCK_BACKUP_TAB') {
    (async () => {
      const settings = await getSettings();
      const snaps = await requestTabFramesPush(msg.tabId, {
        blobMode: msg.blobMode || settings.blobMode,
        maxBlobBytes: settings.maxAutoBlobBytes,
        requestPersist: true,
        includeEditorDrafts: settings.includeEditorDrafts
      });
      const results = [];
      for (const s of snaps) {
        results.push(await ingestRawSnapshot(s, settings));
      }
      sendResponse({ ok: true, frameCount: snaps.length, results });
    })().catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'PCK_BACKUP_ALL_OPEN') {
    backupOpenPerchanceTabs({ blobMode: msg.blobMode })
      .then(results => sendResponse({ ok: true, results }))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === 'PCK_FLUSH_TO_DISK') {
    flushUnsyncedVaultToDisk()
      .then(res => sendResponse(res))
      .catch(err => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
