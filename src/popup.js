import { originToShortId } from './codec.js';
import { getLatestSnapshotForOrigin, getSyncDirRecord, listVaultOrigins } from './vault-db.js';
import { queryFolderAccess } from './folder-sync.js';

const tipBtn = document.getElementById('tipBtn');
const tabLockPill = document.getElementById('tabLockPill');
const tabDesc = document.getElementById('tabDesc');
const backupTabBtn = document.getElementById('backupTabBtn');
const backupFullBtn = document.getElementById('backupFullBtn');
const popupStatus = document.getElementById('popupStatus');
const syncFolderPill = document.getElementById('syncFolderPill');
const vaultStats = document.getElementById('vaultStats');
const openVaultBtn = document.getElementById('openVaultBtn');
const backupAllBtn = document.getElementById('backupAllBtn');
const recentList = document.getElementById('recentList');

let activePerchanceTab = null;

function showStatus(msg) {
  popupStatus.hidden = false;
  popupStatus.textContent = msg;
}

function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function displayLabel(meta) {
  if (meta.generatorSlug) return meta.generatorSlug;
  if (meta.generatorTitle) return meta.generatorTitle;
  const short = originToShortId(meta.origin);
  return short.length > 22 ? `${short.slice(0, 12)}...perchance` : short;
}

function downloadSnapshotJson(snap) {
  const slug = snap.generatorSlug || originToShortId(snap.origin);
  const stamp = (snap.capturedAt || new Date().toISOString()).replace(/[:.]/g, '-');
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({
    url,
    filename: `perchance-backup-${slug}-${stamp}.json`,
    saveAs: true
  }, () => {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });
}

async function refreshVaultSummary() {
  const origins = await listVaultOrigins();
  const totalBytes = origins.reduce((acc, o) => acc + (o.approxBytes || 0), 0);
  const totalThreads = origins.reduce((acc, o) => acc + ((o.summary && o.summary.threadCount) || 0), 0);
  const totalStories = origins.reduce((acc, o) => acc + ((o.summary && o.summary.storyCount) || 0), 0);

  vaultStats.textContent = `${origins.length} generator origins · ${totalThreads} threads · ${totalStories} stories · ${fmtBytes(totalBytes)} in eviction-proof vault`;

  const dirRec = await getSyncDirRecord();
  if (!dirRec || !dirRec.handle) {
    syncFolderPill.className = 'pill';
    syncFolderPill.textContent = 'No Sync Folder';
  } else {
    const perm = await queryFolderAccess(dirRec.handle, false);
    if (perm === 'granted') {
      syncFolderPill.className = 'pill ok';
      syncFolderPill.textContent = `Synced: ${dirRec.name}`;
    } else {
      syncFolderPill.className = 'pill warn';
      syncFolderPill.textContent = `Click Vault to Re-auth (${dirRec.name})`;
    }
  }

  recentList.innerHTML = '';
  if (origins.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No Perchance snapshots captured yet.';
    recentList.appendChild(empty);
    return;
  }

  for (const meta of origins.slice(0, 5)) {
    const row = document.createElement('div');
    row.className = 'list-item';

    const main = document.createElement('div');
    main.className = 'list-item-main';

    const title = document.createElement('div');
    title.className = 'list-item-title';
    title.textContent = displayLabel(meta);

    const sub = document.createElement('div');
    sub.className = 'list-item-sub';
    const s = meta.summary || {};
    const bits = [];
    if (s.threadCount) bits.push(`${s.threadCount} threads`);
    if (s.characterCount) bits.push(`${s.characterCount} chars`);
    if (s.storyCount) bits.push(`${s.storyCount} stories`);
    if (!bits.length) bits.push(`${s.recordCount || 0} IDB recs, ${s.localStorageCount || 0} keys`);
    bits.push(fmtBytes(meta.approxBytes));
    sub.textContent = bits.join(' · ');

    main.appendChild(title);
    main.appendChild(sub);

    const dlBtn = document.createElement('button');
    dlBtn.textContent = 'JSON';
    dlBtn.title = 'Download latest backup JSON';
    dlBtn.addEventListener('click', async () => {
      const snap = await getLatestSnapshotForOrigin(meta.origin);
      if (snap) downloadSnapshotJson(snap);
    });

    row.appendChild(main);
    row.appendChild(dlBtn);
    recentList.appendChild(row);
  }
}

async function inspectActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !/^https:\/\/([a-z0-9-]+\.)?perchance\.org\//i.test(tab.url)) {
    tabLockPill.className = 'pill';
    tabLockPill.textContent = 'Not Perchance';
    tabDesc.textContent = 'Open any perchance.org generator tab to lock storage and capture live chats.';
    backupTabBtn.disabled = true;
    backupFullBtn.disabled = true;
    return;
  }

  activePerchanceTab = tab;
  backupTabBtn.disabled = false;
  backupFullBtn.disabled = false;

  try {
    const ping = await chrome.tabs.sendMessage(tab.id, { type: 'PCK_PING_FRAME', requestPersist: true });
    if (ping && ping.persisted) {
      tabLockPill.className = 'pill ok';
      tabLockPill.textContent = 'Eviction Lock ON';
    } else {
      tabLockPill.className = 'pill warn';
      tabLockPill.textContent = 'Best-Effort (Vault Active)';
    }
    const slug = (ping && ping.generatorSlug) || new URL(tab.url).pathname.slice(1) || tab.title || 'Perchance';
    tabDesc.textContent = `Ready on ${slug}`;
  } catch {
    tabLockPill.className = 'pill warn';
    tabLockPill.textContent = 'Reload Tab Once';
    tabDesc.textContent = 'Reload this Perchance tab once so Chat Keeper can attach to its frames.';
  }
}

async function runTabBackup(blobMode) {
  if (!activePerchanceTab) return;
  backupTabBtn.disabled = true;
  backupFullBtn.disabled = true;
  showStatus('Capturing all Perchance frames in this tab...');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'PCK_BACKUP_TAB',
      tabId: activePerchanceTab.id,
      blobMode
    });
    if (!res || !res.ok) {
      showStatus(`Backup failed: ${(res && res.error) || 'unknown error'}`);
    } else {
      const nonEmpty = (res.results || []).filter(r => r && !r.empty);
      const synced = nonEmpty.filter(r => r.diskSync && r.diskSync.synced).length;
      showStatus(
        nonEmpty.length > 0
          ? `Saved ${nonEmpty.length} frame(s) to Vault${synced ? ` & Sync Folder (${synced})` : ''}.`
          : 'Checked frames (no IndexedDB/localStorage records found yet).'
      );
      await refreshVaultSummary();
    }
  } finally {
    backupTabBtn.disabled = false;
    backupFullBtn.disabled = false;
  }
}

backupTabBtn.addEventListener('click', () => runTabBackup('skip-large'));
backupFullBtn.addEventListener('click', () => runTabBackup('all'));

backupAllBtn.addEventListener('click', async () => {
  backupAllBtn.disabled = true;
  showStatus('Backing up all open Perchance tabs...');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PCK_BACKUP_ALL_OPEN' });
    const saved = ((res && res.results) || []).filter(r => r && !r.empty).length;
    showStatus(`Backed up ${saved} active Perchance frame(s).`);
    await refreshVaultSummary();
  } finally {
    backupAllBtn.disabled = false;
  }
});

openVaultBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

(async function init() {
  const res = await chrome.runtime.sendMessage({ type: 'PCK_GET_SETTINGS' }).catch(() => null);
  if (res && res.settings) {
    tipBtn.href = res.settings.tipUrl;
    tipBtn.textContent = `♥ ${res.settings.tipLabel}`;
  }
  await Promise.all([inspectActiveTab(), refreshVaultSummary()]);
})();
