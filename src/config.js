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
  tipLabel: 'Tip Jar',
  tipUrl: 'https://ko-fi.com/jawless'
});

export const VAULT_DB_NAME = 'PerchanceChatKeeperVault';
export const VAULT_DB_VERSION = 1;
export const ALARM_AUTO_BACKUP = 'pck-auto-backup';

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
  s.tipLabel = String(s.tipLabel || 'Tip Jar').trim().slice(0, 32) || 'Tip Jar';
  const url = String(s.tipUrl || '').trim();
  s.tipUrl = /^https:\/\//i.test(url) && !/^https:\/\/ko-fi\.com\/?$/i.test(url)
    ? url
    : DEFAULT_SETTINGS.tipUrl;
  return s;
}
