import { extractPortableChatExport, originToShortId } from './codec.js';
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

function downloadPortableChatJson(snap) {
  const slug = snap.generatorSlug || originToShortId(snap.origin);
  const stamp = (snap.capturedAt || new Date().toISOString()).replace(/[:.]/g, '-');
  const portable = extractPortableChatExport(snap, { redactSecrets: false }) || snap;
  const prefix = portable.type === 'dad-full' ? `${slug}-dad-full-backup` : `${slug}-chats`;
  const blob = new Blob([JSON.stringify(portable, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  chrome.downloads.download({
    url,
    filename: `${prefix}-${stamp}.json`,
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
  const totalChats = totalThreads + totalStories;

  vaultStats.textContent = `${origins.length} generator origins · ${totalChats} chats/stories · ${fmtBytes(totalBytes)} in eviction-proof vault`;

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
    empty.textContent = 'No Perchance chat snapshots captured yet.';
    recentList.appendChild(empty);
    return;
  }

  for (const meta of origins.slice(0, 6)) {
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
    if (s.threadCount) {
      bits.push(`${s.threadCount} stories${s.messageOrNodeCount ? ` (${s.messageOrNodeCount} nodes)` : ''}`);
    }
    if (s.storyCount) bits.push(`${s.storyCount} RPG stories`);
    if (s.characterCount) bits.push(`${s.characterCount} chars`);
    if (s.galleryItemCount && !s.threadCount && !s.storyCount) bits.push(`${s.galleryItemCount} gallery items`);
    if (!bits.length) bits.push(`${s.recordCount || 0} IDB recs, ${s.localStorageCount || 0} keys`);
    bits.push(fmtBytes(meta.approxBytes));
    sub.textContent = bits.join(' · ');

    main.appendChild(title);
    main.appendChild(sub);

    if (s.sampleTitles && s.sampleTitles.length > 0) {
      const sample = document.createElement('div');
      sample.className = 'list-item-sub';
      sample.style.color = '#34d399';
      sample.textContent = s.sampleTitles.slice(0, 2).join(' · ');
      main.appendChild(sample);
    }

    const dlBtn = document.createElement('button');
    dlBtn.textContent = 'Chat JSON';
    dlBtn.title = 'Download clean chat & story export JSON (DadChat dad-full / Perchance chats — no generator code)';
    dlBtn.addEventListener('click', async () => {
      const snap = await getLatestSnapshotForOrigin(meta.origin);
      if (snap) downloadPortableChatJson(snap);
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
  showStatus('Capturing runtime generator frames in this tab...');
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
      const storiesFound = nonEmpty.reduce(
        (acc, r) => acc + ((r.summary && (r.summary.threadCount + r.summary.storyCount)) || 0),
        0
      );
      showStatus(
        nonEmpty.length > 0
          ? `Saved ${nonEmpty.length} generator frame(s) (${storiesFound} stories/threads)${synced ? ` & Sync Folder` : ''}.`
          : 'Checked frames (no runtime chat/story databases found in this tab yet).'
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
  showStatus('Backing up all open Perchance generator tabs...');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PCK_BACKUP_ALL_OPEN' });
    const saved = ((res && res.results) || []).filter(r => r && !r.empty);
    const storiesFound = saved.reduce(
      (acc, r) => acc + ((r.summary && (r.summary.threadCount + r.summary.storyCount)) || 0),
      0
    );
    showStatus(`Backed up ${saved.length} generator frame(s) (${storiesFound} stories/threads).`);
    await refreshVaultSummary();
  } finally {
    backupAllBtn.disabled = false;
  }
});

openVaultBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

(async function init() {
  await chrome.runtime.sendMessage({ type: 'PCK_RECONCILE_VAULT' }).catch(() => null);
  const res = await chrome.runtime.sendMessage({ type: 'PCK_GET_SETTINGS' }).catch(() => null);
  if (res && res.settings) {
    tipBtn.href = res.settings.tipUrl;
    tipBtn.textContent = `♥ ${res.settings.tipLabel}`;
  }
  await Promise.all([inspectActiveTab(), refreshVaultSummary()]);
})();
