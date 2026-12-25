import { isRuntimeGeneratorOrigin } from './config.js';
import {
  computeContentHash,
  convertExternalExportToSnapshot,
  extractPortableChatExport,
  originToShortId,
  summarizeSnapshot
} from './codec.js';
import {
  clearSyncDirHandle,
  deleteOriginFromVault,
  getLatestSnapshotForOrigin,
  getSyncDirRecord,
  listVaultOrigins,
  markOriginDiskSynced,
  saveSyncDirHandle,
  storeSnapshotInVault
} from './vault-db.js';
import { queryFolderAccess, syncSnapshotToFolder } from './folder-sync.js';

const tipBtn = document.getElementById('tipBtn');
const folderStatusPill = document.getElementById('folderStatusPill');
const chooseFolderBtn = document.getElementById('chooseFolderBtn');
const reauthFlushBtn = document.getElementById('reauthFlushBtn');
const flushNowBtn = document.getElementById('flushNowBtn');
const disconnectFolderBtn = document.getElementById('disconnectFolderBtn');
const globalBanner = document.getElementById('globalBanner');

const originCount = document.getElementById('originCount');
const searchInput = document.getElementById('searchInput');
const originsList = document.getElementById('originsList');

const backupOpenBtn = document.getElementById('backupOpenBtn');
const exportAllVaultBtn = document.getElementById('exportAllVaultBtn');
const importJsonInput = document.getElementById('importJsonInput');

const rescueOriginsBox = document.getElementById('rescueOriginsBox');
const rescueBlobMode = document.getElementById('rescueBlobMode');
const loadOriginListInput = document.getElementById('loadOriginListInput');
const startRescueBtn = document.getElementById('startRescueBtn');
const stopRescueBtn = document.getElementById('stopRescueBtn');
const rescueProgressWrap = document.getElementById('rescueProgressWrap');
const rescueProgressBar = document.getElementById('rescueProgressBar');
const rescueStatus = document.getElementById('rescueStatus');

const setAutoPersist = document.getElementById('setAutoPersist');
const setAutoBackup = document.getElementById('setAutoBackup');
const setRedactSecrets = document.getElementById('setRedactSecrets');
const setIncludeEditorDrafts = document.getElementById('setIncludeEditorDrafts');
const setIntervalMin = document.getElementById('setIntervalMin');
const setKeepVersions = document.getElementById('setKeepVersions');
const setTipLabel = document.getElementById('setTipLabel');
const setTipUrl = document.getElementById('setTipUrl');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');

let cachedOrigins = [];
let currentSettings = null;
let stopRescueRequested = false;

function notify(msg) {
  globalBanner.hidden = false;
  globalBanner.textContent = msg;
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtDate(iso) {
  if (!iso) return 'n/a';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function normalizeOriginEntry(line) {
  const s = String(line || '').trim();
  if (!s) return null;
  let candidate = null;
  if (/^https:\/\/([a-z0-9-]+\.)?perchance\.org$/i.test(s)) {
    candidate = s.toLowerCase();
  } else if (/^https:\/\/([a-z0-9-]+\.)?perchance\.org\//i.test(s)) {
    try { candidate = new URL(s).origin.toLowerCase(); } catch { candidate = null; }
  } else {
    const mFolder = /^https_([a-z0-9.-]*perchance\.org)_0\.indexeddb\.(?:leveldb|blob)$/i.exec(s);
    if (mFolder) candidate = `https://${mFolder[1].toLowerCase()}`;
    else if (/^[a-f0-9]{32}$/i.test(s)) candidate = `https://${s.toLowerCase()}.perchance.org`;
    else if (/^[a-z0-9-]+\.perchance\.org$/i.test(s)) candidate = `https://${s.toLowerCase()}`;
  }
  if (!candidate) return null;
  const allowEditor = Boolean(currentSettings && currentSettings.includeEditorDrafts);
  return isRuntimeGeneratorOrigin(candidate, { includeEditorDrafts: allowEditor }) ? candidate : null;
}

async function refreshFolderUi() {
  const rec = await getSyncDirRecord();
  if (!rec || !rec.handle) {
    folderStatusPill.className = 'pill';
    folderStatusPill.textContent = 'Not Connected';
    reauthFlushBtn.hidden = true;
    flushNowBtn.hidden = true;
    disconnectFolderBtn.hidden = true;
    return;
  }
  const perm = await queryFolderAccess(rec.handle, false);
  disconnectFolderBtn.hidden = false;
  if (perm === 'granted') {
    folderStatusPill.className = 'pill ok';
    folderStatusPill.textContent = `Active: ${rec.name}`;
    reauthFlushBtn.hidden = true;
    flushNowBtn.hidden = false;
  } else {
    folderStatusPill.className = 'pill warn';
    folderStatusPill.textContent = `Needs Click to Re-authorize: ${rec.name}`;
    reauthFlushBtn.hidden = false;
    flushNowBtn.hidden = true;
  }
}

function renderOrigins() {
  const q = searchInput.value.trim().toLowerCase();
  const filtered = cachedOrigins.filter(o => {
    if (!q) return true;
    const s = o.summary || {};
    const hay = [
      o.origin,
      o.generatorSlug,
      o.generatorTitle,
      ...(s.detectedKinds || []),
      ...(s.sampleTitles || [])
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });

  originCount.textContent = `${filtered.length}${q ? ` / ${cachedOrigins.length}` : ''}`;
  originsList.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = q
      ? 'No matching saved origins.'
      : 'No snapshots stored yet. Open a Perchance generator, import a DadChat backup, or run Bulk Origin Rescue.';
    originsList.appendChild(empty);
    return;
  }

  for (const meta of filtered) {
    const row = document.createElement('div');
    row.className = 'list-item';

    const main = document.createElement('div');
    main.className = 'list-item-main';

    const title = document.createElement('div');
    title.className = 'list-item-title';
    const label = meta.generatorSlug
      ? `${meta.generatorSlug}${meta.generatorTitle ? ` — ${meta.generatorTitle}` : ''}`
      : (meta.generatorTitle || originToShortId(meta.origin));
    title.textContent = label;

    const sub = document.createElement('div');
    sub.className = 'list-item-sub';
    const s = meta.summary || {};
    const parts = [meta.origin];
    if (s.threadCount) {
      let threadDesc = `${s.threadCount} stories/threads`;
      if (s.messageOrNodeCount) threadDesc += ` (${s.messageOrNodeCount} nodes)`;
      if (s.saveSlotCount && s.saveSlotThreadCount) threadDesc += ` [${s.saveSlotCount} save slot]`;
      parts.push(threadDesc);
    }
    if (s.storyCount) parts.push(`${s.storyCount} RPG stories`);
    if (s.characterCount) parts.push(`${s.characterCount} chars`);
    if (s.lorebookCount) parts.push(`${s.lorebookCount} lore/world entries`);
    if (s.galleryItemCount) parts.push(`${s.galleryItemCount} gallery items`);
    parts.push(`${s.dbCount || 0} DBs / ${s.recordCount || 0} recs`);
    parts.push(fmtBytes(meta.approxBytes));
    parts.push(`Saved ${fmtDate(meta.latestCapturedAt)}`);
    if (meta.lastDiskSyncedHash === meta.latestHash) parts.push('Disk Synced ✓');
    sub.textContent = parts.join(' · ');

    main.appendChild(title);
    main.appendChild(sub);

    if (s.sampleTitles && s.sampleTitles.length > 0) {
      const sample = document.createElement('div');
      sample.className = 'list-item-sub';
      sample.style.color = '#34d399';
      sample.textContent = `Stories: ${s.sampleTitles.slice(0, 6).join(' · ')}`;
      main.appendChild(sample);
    }

    const actions = document.createElement('div');
    actions.className = 'btn-row';
    actions.style.marginTop = '0';

    const chatDlBtn = document.createElement('button');
    chatDlBtn.className = 'primary';
    chatDlBtn.textContent = 'Chat JSON';
    chatDlBtn.title = 'Download clean stories/chats JSON (DadChat dad-full export or Perchance chats — zero generator source code)';
    chatDlBtn.addEventListener('click', async () => {
      const snap = await getLatestSnapshotForOrigin(meta.origin);
      if (!snap) return;
      const slug = meta.generatorSlug || originToShortId(meta.origin);
      const portable = extractPortableChatExport(snap, { redactSecrets: false }) || snap;
      const suffix = portable.type === 'dad-full' ? 'dad-full-backup' : 'chats';
      downloadJsonObject(portable, `${slug}-${suffix}.json`);
    });
    actions.appendChild(chatDlBtn);

    if (!String(meta.origin || '').startsWith('imported://')) {
      const restoreBtn = document.createElement('button');
      restoreBtn.textContent = 'Restore';
      restoreBtn.title = 'Merge/restore this snapshot back into its original <hash>.perchance.org Chrome storage';
      restoreBtn.addEventListener('click', () => restoreOriginSnapshot(meta));
      actions.appendChild(restoreBtn);
    }

    const mergeTabBtn = document.createElement('button');
    mergeTabBtn.textContent = 'Merge to Open Tab';
    mergeTabBtn.title = 'Merge these stories & characters into an open Perchance generator tab (great for imported DadChat backups or upgraded generators)';
    mergeTabBtn.addEventListener('click', () => mergeSnapshotIntoOpenPerchanceTab(meta));
    actions.appendChild(mergeTabBtn);

    const rawDlBtn = document.createElement('button');
    rawDlBtn.textContent = 'Raw IDB';
    rawDlBtn.title = 'Download raw structured-clone IndexedDB + localStorage snapshot wrapper';
    rawDlBtn.addEventListener('click', async () => {
      const snap = await getLatestSnapshotForOrigin(meta.origin);
      if (!snap) return;
      downloadJsonObject(snap, `perchance-raw-idb-${meta.generatorSlug || originToShortId(meta.origin)}.json`);
    });
    actions.appendChild(rawDlBtn);

    const delBtn = document.createElement('button');
    delBtn.className = 'danger';
    delBtn.textContent = '×';
    delBtn.title = 'Remove from extension vault (never deletes files already synced to disk)';
    delBtn.addEventListener('click', async () => {
      if (!confirm(`Remove ${label} from the extension vault? (Files in your Disk Sync folder are untouched.)`)) return;
      await deleteOriginFromVault(meta.origin);
      await loadVaultOrigins();
    });
    actions.appendChild(delBtn);

    row.appendChild(main);
    row.appendChild(actions);
    originsList.appendChild(row);
  }
}

function downloadJsonObject(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({ url, filename, saveAs: true }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 12000);
  });
}

async function loadVaultOrigins() {
  cachedOrigins = await listVaultOrigins();
  renderOrigins();
}

function waitForTabComplete(tabId, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      setTimeout(resolve, 450);
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);
  });
}

async function sendTabMessageWithRetry(tabId, payload, maxAttempts = 6, delayMs = 350) {
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, payload);
      if (res) return res;
    } catch (err) {
      lastErr = err;
    }
    await sleep(delayMs);
  }
  if (lastErr) throw lastErr;
  return null;
}

async function restoreOriginSnapshot(meta) {
  const snap = await getLatestSnapshotForOrigin(meta.origin);
  if (!snap) {
    notify('Snapshot not found in vault.');
    return;
  }
  notify(`Restoring & merging ${meta.generatorSlug || meta.origin} into Chrome storage...`);
  let helperTab = null;
  try {
    helperTab = await chrome.tabs.create({ url: `${snap.origin}/`, active: false });
    await waitForTabComplete(helperTab.id, 12000);
    const res = await sendTabMessageWithRetry(helperTab.id, {
      type: 'PCK_RESTORE_FRAME',
      targetOrigin: snap.origin,
      snapshot: snap,
      options: { clearExisting: false },
      reloadAfter: false
    });
    if (res && res.ok) {
      notify(
        `Restored ${res.idbRecords} IndexedDB record(s) and ${res.lsRestored} localStorage key(s) into ${snap.origin}. ` +
        (meta.generatorSlug ? `Opening perchance.org/${meta.generatorSlug}...` : 'Reload any open Perchance tab to view.')
      );
      if (meta.generatorSlug) {
        await chrome.tabs.create({ url: `https://perchance.org/${meta.generatorSlug}`, active: true });
      }
    } else {
      notify(`Restore failed: ${(res && res.error) || 'No response from frame'}`);
    }
  } catch (err) {
    notify(`Restore error: ${err && err.message ? err.message : err}`);
  } finally {
    if (helperTab && helperTab.id) {
      await chrome.tabs.remove(helperTab.id).catch(() => {});
    }
  }
}

async function mergeSnapshotIntoOpenPerchanceTab(meta) {
  const snap = await getLatestSnapshotForOrigin(meta.origin);
  if (!snap) {
    notify('Snapshot not found in vault.');
    return;
  }
  const tabs = await chrome.tabs.query({
    url: ['https://perchance.org/*', 'https://*.perchance.org/*']
  });
  if (tabs.length === 0) {
    notify('Open the target Perchance generator tab (e.g. perchance.org/dad-chat-ranker) first, then click "Merge to Open Tab".');
    return;
  }

  // Prefer an open tab matching generatorSlug if present, otherwise the most recently active Perchance tab
  let targetTab = tabs.find(t => meta.generatorSlug && t.url && t.url.toLowerCase().includes(`/${meta.generatorSlug.toLowerCase()}`));
  if (!targetTab) {
    targetTab = tabs.find(t => t.active) || tabs[0];
  }

  try {
    const res = await sendTabMessageWithRetry(targetTab.id, {
      type: 'PCK_RESTORE_FRAME',
      allowAnyRuntimeOrigin: true,
      snapshot: snap,
      options: { clearExisting: false },
      reloadAfter: true
    }, 4, 300);

    if (res && res.ok) {
      const s = snap.summary || {};
      notify(
        `Merged ${s.threadCount || res.idbRecords} stories/records into open tab "${targetTab.title || targetTab.url}" (${res.origin}) and reloaded the generator frame.`
      );
      await chrome.tabs.update(targetTab.id, { active: true }).catch(() => {});
    } else {
      notify('Could not reach the runtime generator iframe in that tab. Reload the Perchance tab once, wait for the generator to appear, and click "Merge to Open Tab" again.');
    }
  } catch (err) {
    notify(`Merge to open tab failed (reload the Perchance tab once so Chat Keeper attaches): ${err && err.message ? err.message : err}`);
  }
}

// --- Folder Sync Controls ---
chooseFolderBtn.addEventListener('click', async () => {
  if (typeof window.showDirectoryPicker !== 'function') {
    notify('File System Access API is not supported in this browser.');
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await saveSyncDirHandle(handle);
    await refreshFolderUi();
    notify(`Connected sync folder "${handle.name}". Flushing vault snapshots & chats-latest.json exports...`);
    const res = await chrome.runtime.sendMessage({ type: 'PCK_FLUSH_TO_DISK' });
    if (res && res.ok) {
      notify(`Folder "${handle.name}" synced: ${res.written} new snapshot(s) written, ${res.skipped} current.`);
      await loadVaultOrigins();
    }
  } catch (err) {
    if (err && err.name !== 'AbortError') {
      notify(`Could not select folder: ${err.message || err}`);
    }
  }
});

reauthFlushBtn.addEventListener('click', async () => {
  const rec = await getSyncDirRecord();
  if (!rec || !rec.handle) return;
  const perm = await queryFolderAccess(rec.handle, true);
  await refreshFolderUi();
  if (perm === 'granted') {
    const res = await chrome.runtime.sendMessage({ type: 'PCK_FLUSH_TO_DISK' });
    if (res && res.ok) {
      notify(`Re-authorized "${rec.name}": ${res.written} written, ${res.skipped} current.`);
      await loadVaultOrigins();
    }
  }
});

flushNowBtn.addEventListener('click', async () => {
  flushNowBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PCK_FLUSH_TO_DISK' });
    if (res && res.ok) {
      notify(`Synced to folder: ${res.written} new snapshot(s) written, ${res.skipped} already current.`);
      await loadVaultOrigins();
    } else {
      notify(`Sync skipped: ${(res && res.reason) || 'unknown'}`);
    }
  } finally {
    flushNowBtn.disabled = false;
  }
});

disconnectFolderBtn.addEventListener('click', async () => {
  await clearSyncDirHandle();
  await refreshFolderUi();
  notify('Disconnected sync folder (existing backup files on disk were left untouched).');
});

// --- Backup Open / Export / Import ---
backupOpenBtn.addEventListener('click', async () => {
  backupOpenBtn.disabled = true;
  notify('Capturing all open Perchance generator frames...');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PCK_BACKUP_ALL_OPEN' });
    const saved = ((res && res.results) || []).filter(r => r && !r.empty);
    const totalStories = saved.reduce(
      (acc, r) => acc + ((r.summary && (r.summary.threadCount + r.summary.storyCount)) || 0),
      0
    );
    notify(`Captured ${saved.length} runtime generator frame(s) (${totalStories} stories/threads found).`);
    await loadVaultOrigins();
  } finally {
    backupOpenBtn.disabled = false;
  }
});

exportAllVaultBtn.addEventListener('click', async () => {
  const origins = await listVaultOrigins();
  const snapshots = [];
  for (const o of origins) {
    const snap = await getLatestSnapshotForOrigin(o.origin);
    if (snap) snapshots.push(snap);
  }
  const bundle = {
    format: 'perchance-chat-keeper-vault-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    originCount: snapshots.length,
    snapshots
  };
  const stamp = new Date().toISOString().slice(0, 10);
  downloadJsonObject(bundle, `perchance-chat-keeper-vault-${stamp}.json`);
});

importJsonInput.addEventListener('change', async () => {
  const file = importJsonInput.files && importJsonInput.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    let list = [];
    if (parsed && parsed.format === 'perchance-chat-keeper-vault-bundle' && Array.isArray(parsed.snapshots)) {
      list = parsed.snapshots
        .map(s => convertExternalExportToSnapshot(s, { filename: file.name }))
        .filter(Boolean);
    } else {
      const converted = convertExternalExportToSnapshot(parsed, { filename: file.name });
      if (converted) list = [converted];
    }

    if (list.length === 0) {
      notify('Unrecognized JSON file. Supported formats: DadChat full backup (type "dad-full" / DCranker-full-backup-*.json), Perchance Chat JSON, or Chat Keeper Vault snapshots.');
      return;
    }

    let imported = 0;
    let totalThreads = 0;
    let totalChars = 0;
    const dirRec = await getSyncDirRecord();

    for (const snap of list) {
      snap.summary = summarizeSnapshot(snap);
      snap.contentHash = await computeContentHash(snap);
      totalThreads += (snap.summary.threadCount || 0) + (snap.summary.storyCount || 0);
      totalChars += snap.summary.characterCount || 0;

      const vRes = await storeSnapshotInVault(snap, {
        keepVersions: (currentSettings && currentSettings.keepVersionsPerOrigin) || 10
      });
      imported += 1;

      if (dirRec && dirRec.handle) {
        const dRes = await syncSnapshotToFolder(dirRec.handle, snap, {
          redactSecretsOnDisk: !currentSettings || currentSettings.redactSecretsOnDisk,
          requestPermission: false
        });
        if (dRes.synced) await markOriginDiskSynced(snap.origin, vRes.snapshotId, snap.contentHash);
      }
    }

    notify(
      `Imported ${imported} backup(s) (${totalThreads} stories/threads, ${totalChars} characters) into Vault` +
      `${dirRec && dirRec.handle ? ' & Sync Folder' : ''}. Use "Chat JSON" to export or "Merge to Open Tab" to load into any live DadChat tab.`
    );
    await loadVaultOrigins();
  } catch (err) {
    notify(`Import failed: ${err.message || err}`);
  } finally {
    importJsonInput.value = '';
  }
});

// --- Bulk Origin Rescue ---
loadOriginListInput.addEventListener('change', async () => {
  const file = loadOriginListInput.files && loadOriginListInput.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    let origins = [];
    if (text.trim().startsWith('[') || text.trim().startsWith('{')) {
      const parsed = JSON.parse(text);
      const arr = Array.isArray(parsed) ? parsed : (parsed.origins || []);
      origins = arr
        .map(x => (typeof x === 'string' ? normalizeOriginEntry(x) : normalizeOriginEntry(x && x.origin)))
        .filter(Boolean);
    } else {
      origins = text.split(/\r?\n/).map(normalizeOriginEntry).filter(Boolean);
    }
    const uniq = Array.from(new Set(origins));
    rescueOriginsBox.value = uniq.join('\n');
    rescueStatus.hidden = false;
    rescueStatus.textContent = `Loaded ${uniq.length} runtime generator origin(s) ready to sweep (editor/utility subdomains automatically excluded).`;
  } catch (err) {
    rescueStatus.hidden = false;
    rescueStatus.textContent = `Failed to parse origin list: ${err.message || err}`;
  } finally {
    loadOriginListInput.value = '';
  }
});

stopRescueBtn.addEventListener('click', () => {
  stopRescueRequested = true;
});

startRescueBtn.addEventListener('click', async () => {
  const origins = Array.from(
    new Set(rescueOriginsBox.value.split(/\r?\n/).map(normalizeOriginEntry).filter(Boolean))
  );
  if (origins.length === 0) {
    rescueStatus.hidden = false;
    rescueStatus.textContent = 'Paste or load at least one runtime <hash>.perchance.org origin first.';
    return;
  }

  stopRescueRequested = false;
  startRescueBtn.disabled = true;
  stopRescueBtn.disabled = false;
  rescueProgressWrap.hidden = false;
  rescueProgressBar.style.width = '0%';
  rescueStatus.hidden = false;

  const blobMode = rescueBlobMode.value;
  let rescued = 0;
  let rescuedStories = 0;
  let empty = 0;
  let errors = 0;
  let synced = 0;
  let workerTab = null;

  try {
    workerTab = await chrome.tabs.create({ url: 'about:blank', active: false });
    for (let i = 0; i < origins.length; i++) {
      if (stopRescueRequested) break;
      const origin = origins[i];
      const pct = Math.round(((i + 1) / origins.length) * 100);
      rescueProgressBar.style.width = `${pct}%`;
      rescueStatus.textContent =
        `[${i + 1}/${origins.length}] Sweeping ${origin} ... (rescued: ${rescued} origins / ${rescuedStories} stories, empty: ${empty}, disk-synced: ${synced})`;

      try {
        await chrome.tabs.update(workerTab.id, { url: `${origin}/` });
        await waitForTabComplete(workerTab.id, 10000);
        const cap = await sendTabMessageWithRetry(workerTab.id, {
          type: 'PCK_CAPTURE_FRAME',
          targetOrigin: origin,
          options: {
            blobMode,
            maxBlobBytes: (currentSettings && currentSettings.maxAutoBlobBytes) || 512 * 1024,
            requestPersist: true
          }
        }, 6, 350);

        if (cap && cap.ok && cap.snapshot) {
          const ing = await chrome.runtime.sendMessage({
            type: 'PCK_AUTO_SNAPSHOT',
            reason: 'manual',
            snapshot: cap.snapshot
          });
          if (ing && ing.ok && !ing.empty) {
            rescued += 1;
            if (ing.summary) {
              rescuedStories += (ing.summary.threadCount || 0) + (ing.summary.storyCount || 0);
            }
            if (ing.diskSync && ing.diskSync.synced) synced += 1;
          } else {
            empty += 1;
          }
        } else {
          errors += 1;
        }
      } catch {
        errors += 1;
      }

      if ((i + 1) % 8 === 0) {
        await loadVaultOrigins();
      }
    }
  } finally {
    if (workerTab && workerTab.id) {
      await chrome.tabs.remove(workerTab.id).catch(() => {});
    }
    startRescueBtn.disabled = false;
    stopRescueBtn.disabled = true;
    await loadVaultOrigins();
    rescueStatus.textContent =
      `${stopRescueRequested ? 'Stopped' : 'Complete'}: swept ${origins.length} origin(s) -> ` +
      `${rescued} origins with data (${rescuedStories} stories/threads rescued, ${synced} written to Sync Folder), ${empty} empty, ${errors} unreachable.`;
  }
});

// --- Settings ---
async function loadSettingsUi() {
  const res = await chrome.runtime.sendMessage({ type: 'PCK_GET_SETTINGS' });
  if (!res || !res.settings) return;
  currentSettings = res.settings;
  setAutoPersist.checked = currentSettings.autoPersistLock;
  setAutoBackup.checked = currentSettings.autoBackupEnabled;
  setRedactSecrets.checked = currentSettings.redactSecretsOnDisk;
  setIncludeEditorDrafts.checked = Boolean(currentSettings.includeEditorDrafts);
  setIntervalMin.value = currentSettings.autoBackupMinutes;
  setKeepVersions.value = currentSettings.keepVersionsPerOrigin;
  setTipLabel.value = currentSettings.tipLabel;
  setTipUrl.value = currentSettings.tipUrl;
  tipBtn.href = currentSettings.tipUrl;
  tipBtn.textContent = `♥ ${currentSettings.tipLabel}`;
}

saveSettingsBtn.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({
    type: 'PCK_SAVE_SETTINGS',
    settings: {
      autoPersistLock: setAutoPersist.checked,
      autoBackupEnabled: setAutoBackup.checked,
      redactSecretsOnDisk: setRedactSecrets.checked,
      includeEditorDrafts: setIncludeEditorDrafts.checked,
      autoBackupMinutes: Number(setIntervalMin.value),
      keepVersionsPerOrigin: Number(setKeepVersions.value),
      tipLabel: setTipLabel.value,
      tipUrl: setTipUrl.value
    }
  });
  if (res && res.ok) {
    currentSettings = res.settings;
    tipBtn.href = currentSettings.tipUrl;
    tipBtn.textContent = `♥ ${currentSettings.tipLabel}`;
    await loadVaultOrigins();
    notify('Settings saved.');
  }
});

searchInput.addEventListener('input', renderOrigins);

(async function init() {
  await chrome.runtime.sendMessage({ type: 'PCK_RECONCILE_VAULT' }).catch(() => null);
  await loadSettingsUi();
  await Promise.all([refreshFolderUi(), loadVaultOrigins()]);
})();
