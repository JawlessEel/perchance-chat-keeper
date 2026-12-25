export const DEFAULT_SETTINGS = Object.freeze({
  autoPersistLock: true,
  autoBackupEnabled: true,
  autoBackupMinutes: 5,
  // 'skip-large' keeps auto-saves fast by skipping single binary blobs > maxAutoBlobBytes;
  // 'all' includes every image/audio blob; 'none' skips all binary blobs.
  blobMode: 'skip-large',
  maxAutoBlobBytes: 512 * 1024,
  keepVersionsPerOrigin: 10,
  redactSecretsOnDisk: true,
  // Off by default: https://perchance.org root holds Perchance's code editor drafts/DSL,
  // whereas generator chats/stories live inside https://<hash>.perchance.org child frames.
  includeEditorDrafts: false,
  tipLabel: 'Tip Jar',
  tipUrl: 'https://ko-fi.com/jawless'
});

// Helper/plugin widget subdomains that do not store user generator chat/story databases
// (and in upload.perchance.org's case, carry auth session state we never want in backups).
export const UTILITY_PERCHANCE_HOSTS = new Set([
  'upload.perchance.org',
  'user-uploads.perchance.org',
  'comments-plugin.perchance.org',
  'image-generation.perchance.org',
  'text-generation.perchance.org',
  'ai-agent-worker.perchance.org',
  'ads.perchance.org',
  'ad-sandbox.perchance.org'
]);

export const VAULT_DB_NAME = 'PerchanceChatKeeperVault';
export const VAULT_DB_VERSION = 1;
export const ALARM_AUTO_BACKUP = 'pck-auto-backup';

export function isRuntimeGeneratorOrigin(originOrUrl, { includeEditorDrafts = false } = {}) {
  const raw = String(originOrUrl || '').trim();
  if (!raw) return false;
  if (raw.startsWith('imported://')) return true;
  let host = '';
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (UTILITY_PERCHANCE_HOSTS.has(host)) return false;
  if (host === 'perchance.org' || host === 'www.perchance.org') {
    return Boolean(includeEditorDrafts);
  }
  return /^[a-z0-9-]+\.perchance\.org$/i.test(host);
}

export function sanitizeFrameUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  if (raw.startsWith('imported://')) return raw.split('#')[0].split('?')[0];
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return raw.split('#')[0].split('?')[0];
  }
}

export function normalizeSettings(raw = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  const clampInt = (v, min, max, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : def;
  };
  s.autoPersistLock = Boolean(s.autoPersistLock);
  s.autoBackupEnabled = Boolean(s.autoBackupEnabled);
  s.autoBackupMinutes = clampInt(s.autoBackupMinutes, 1, 120, 5);
  if (!['skip-large', 'all', 'none'].includes(s.blobMode)) s.blobMode = 'skip-large';
  s.maxAutoBlobBytes = clampInt(s.maxAutoBlobBytes, 16 * 1024, 64 * 1024 * 1024, 512 * 1024);
  s.keepVersionsPerOrigin = clampInt(s.keepVersionsPerOrigin, 1, 50, 10);
  s.redactSecretsOnDisk = Boolean(s.redactSecretsOnDisk);
  s.includeEditorDrafts = Boolean(s.includeEditorDrafts);
  s.tipLabel = String(s.tipLabel || 'Tip Jar').trim().slice(0, 32) || 'Tip Jar';
  const url = String(s.tipUrl || '').trim();
  s.tipUrl = /^https:\/\//i.test(url) && !/^https:\/\/ko-fi\.com\/?$/i.test(url)
    ? url
    : DEFAULT_SETTINGS.tipUrl;
  return s;
}
