// Add-only File System Access API writer for syncing snapshots to a user-chosen
// local, Google Drive, OneDrive, Dropbox, or iCloud Drive folder.
// Never deletes or overwrites historical snap-*.json files.

import { safeSlug, originToShortId, scanAndRedactSecrets } from './codec.js';

function formatStamp(isoOrMs) {
  const d = isoOrMs ? new Date(isoOrMs) : new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
}

async function getSubDir(root, parts, create = true) {
  let cur = root;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.includes('/') || part.includes('\\')) {
      throw new Error(`Unsafe folder segment: ${part}`);
    }
    cur = await cur.getDirectoryHandle(part, { create });
  }
  return cur;
}

async function fileExists(dirHandle, filename) {
  try {
    await dirHandle.getFileHandle(filename, { create: false });
    return true;
  } catch (err) {
    if (err && err.name === 'NotFoundError') return false;
    throw err;
  }
}

async function writeTextFile(dirHandle, filename, text) {
  const fh = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fh.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => {});
    throw err;
  }
}

async function readJsonIfPresent(dirHandle, filename) {
  try {
    const fh = await dirHandle.getFileHandle(filename, { create: false });
    const file = await fh.getFile();
    return JSON.parse(await file.text());
  } catch (err) {
    if (err && (err.name === 'NotFoundError' || err instanceof SyntaxError)) return null;
    throw err;
  }
}

export function folderNameForSnapshot(snapshot) {
  const shortOrigin = originToShortId(snapshot.origin);
  const slug = snapshot.generatorSlug ? safeSlug(snapshot.generatorSlug, '') : '';
  if (slug && slug !== shortOrigin) {
    return `${slug}--${shortOrigin.slice(0, 12)}`;
  }
  return safeSlug(shortOrigin, 'perchance-origin');
}

export async function queryFolderAccess(dirHandle, requestIfPrompt = false) {
  if (!dirHandle) return 'missing';
  const opts = { mode: 'readwrite' };
  if (typeof dirHandle.queryPermission === 'function') {
    const status = await dirHandle.queryPermission(opts);
    if (status === 'granted') return 'granted';
    if (requestIfPrompt && typeof dirHandle.requestPermission === 'function') {
      return await dirHandle.requestPermission(opts);
    }
    return status;
  }
  return 'granted';
}

export async function syncSnapshotToFolder(rootDirHandle, snapshot, options = {}) {
  const perm = await queryFolderAccess(rootDirHandle, Boolean(options.requestPermission));
  if (perm !== 'granted') {
    return { synced: false, reason: `permission-${perm}` };
  }

  const redact = options.redactSecretsOnDisk !== false;
  let exportSnap = snapshot;
  let redactedFields = [];
  if (redact) {
    const lsCheck = scanAndRedactSecrets(snapshot.localStorage || {}, { redact: true });
    const dbCheck = scanAndRedactSecrets(snapshot.databases || [], { redact: true });
    redactedFields = [...lsCheck.findings.map(p => `localStorage.${p}`), ...dbCheck.findings.map(p => `databases.${p}`)];
    if (redactedFields.length > 0) {
      exportSnap = {
        ...snapshot,
        redactedFields,
        localStorage: lsCheck.output,
        databases: dbCheck.output
      };
    }
  }

  const folderName = folderNameForSnapshot(exportSnap);
  const originDir = await getSubDir(rootDirHandle, [folderName], true);
  const snapsDir = await getSubDir(originDir, ['snapshots'], true);

  const existingLatest = await readJsonIfPresent(originDir, 'latest.json');
  const sha = String(exportSnap.contentHash || '').slice(0, 64) || 'nohash';
  const sha8 = sha.slice(0, 8);

  if (existingLatest && existingLatest.contentHash === sha && !options.forceWrite) {
    return { synced: true, deduplicated: true, folderName, filename: null, redactedFields };
  }

  const stamp = formatStamp(exportSnap.capturedAt);
  let snapFilename = `snap-${stamp}-${sha8}.json`;
  let suffix = 1;
  while (await fileExists(snapsDir, snapFilename)) {
    const prev = await readJsonIfPresent(snapsDir, snapFilename);
    if (prev && prev.contentHash === sha) {
      return { synced: true, deduplicated: true, folderName, filename: snapFilename, redactedFields };
    }
    snapFilename = `snap-${stamp}-${sha8}-${suffix++}.json`;
  }

  const payloadText = JSON.stringify(exportSnap, null, 2);
  await writeTextFile(snapsDir, snapFilename, payloadText);
  await writeTextFile(originDir, 'latest.json', payloadText);

  // Update root index.json (add/merge entry, never drop existing origins)
  const rootIndex = (await readJsonIfPresent(rootDirHandle, 'index.json')) || {
    format: 'perchance-chat-keeper-index',
    version: 1,
    updatedAt: null,
    origins: {}
  };
  rootIndex.updatedAt = new Date().toISOString();
  if (!rootIndex.origins || typeof rootIndex.origins !== 'object') rootIndex.origins = {};
  rootIndex.origins[exportSnap.origin] = {
    origin: exportSnap.origin,
    generatorSlug: exportSnap.generatorSlug || '',
    generatorTitle: exportSnap.generatorTitle || '',
    folderName,
    latestSnapshot: `${folderName}/snapshots/${snapFilename}`,
    contentHash: sha,
    capturedAt: exportSnap.capturedAt,
    summary: exportSnap.summary || {}
  };
  await writeTextFile(rootDirHandle, 'index.json', JSON.stringify(rootIndex, null, 2));

  return {
    synced: true,
    deduplicated: false,
    folderName,
    filename: snapFilename,
    redactedFields
  };
}
