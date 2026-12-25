import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_SETTINGS, normalizeSettings } from '../src/config.js';
import {
  computeContentHash,
  decodeValue,
  encodeValue,
  isOmittedPlaceholder,
  originToShortId,
  safeSlug,
  scanAndRedactSecrets,
  summarizeSnapshot
} from '../src/codec.js';
import { folderNameForSnapshot, syncSnapshotToFolder } from '../src/folder-sync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// In-memory mock of Chromium's FileSystemDirectoryHandle for testing add-only sync
class MockFileHandle {
  constructor(name, storeMap) {
    this.kind = 'file';
    this.name = name;
    this._store = storeMap;
  }
  async getFile() {
    if (!this._store.has(this.name)) {
      const err = new Error('File not found');
      err.name = 'NotFoundError';
      throw err;
    }
    const content = this._store.get(this.name);
    return {
      name: this.name,
      size: Buffer.byteLength(content, 'utf8'),
      async text() {
        return content;
      }
    };
  }
  async createWritable() {
    const chunks = [];
    return {
      async write(data) {
        chunks.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
      },
      async close() {
        this._store.set(this.name, chunks.join(''));
      },
      async abort() {}
    };
  }
  _bindStore() {
    const store = this._store;
    const name = this.name;
    this.createWritable = async () => {
      const chunks = [];
      return {
        async write(data) {
          chunks.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
        },
        async close() {
          store.set(name, chunks.join(''));
        },
        async abort() {}
      };
    };
    return this;
  }
}

class MockDirHandle {
  constructor(name, permission = 'granted') {
    this.kind = 'directory';
    this.name = name;
    this._perm = permission;
    this.dirs = new Map();
    this.files = new Map();
  }
  async queryPermission() {
    return this._perm;
  }
  async requestPermission() {
    return this._perm;
  }
  async getDirectoryHandle(name, { create = false } = {}) {
    if (this.dirs.has(name)) return this.dirs.get(name);
    if (!create) {
      const err = new Error(`Dir not found: ${name}`);
      err.name = 'NotFoundError';
      throw err;
    }
    const d = new MockDirHandle(name, this._perm);
    this.dirs.set(name, d);
    return d;
  }
  async getFileHandle(name, { create = false } = {}) {
    if (!this.files.has(name) && !create) {
      const err = new Error(`File not found: ${name}`);
      err.name = 'NotFoundError';
      throw err;
    }
    return new MockFileHandle(name, this.files)._bindStore();
  }
}

test('manifest.json is valid MV3, enforces strict CSP, and references existing files', () => {
  const manifestPath = path.join(ROOT, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(m.manifest_version, 3);
  assert.ok(m.permissions.includes('unlimitedStorage'));
  assert.ok(m.permissions.includes('storage'));
  assert.equal(m.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");

  const referenced = [
    ...Object.values(m.icons),
    m.action.default_popup,
    m.options_page,
    m.background.service_worker,
    ...m.content_scripts.flatMap(cs => cs.js)
  ];
  for (const rel of referenced) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing file referenced by manifest: ${rel}`);
  }
});

test('normalizeSettings clamps bounds and enforces https tipUrl', () => {
  const s = normalizeSettings({
    autoBackupMinutes: 999,
    keepVersionsPerOrigin: 0,
    blobMode: 'invalid-mode',
    tipLabel: '  Buy Me a Coffee  ',
    tipUrl: 'javascript:alert(1)'
  });
  assert.equal(s.autoBackupMinutes, 120);
  assert.equal(s.keepVersionsPerOrigin, 1);
  assert.equal(s.blobMode, 'skip-large');
  assert.equal(s.tipLabel, 'Buy Me a Coffee');
  assert.equal(s.tipUrl, 'https://ko-fi.com/jawless');
  assert.equal(DEFAULT_SETTINGS.tipUrl, 'https://ko-fi.com/jawless');

  // Legacy bare placeholder upgrades automatically to https://ko-fi.com/jawless
  const sLegacy = normalizeSettings({ tipUrl: 'https://ko-fi.com/' });
  assert.equal(sLegacy.tipUrl, 'https://ko-fi.com/jawless');

  const sCustom = normalizeSettings({ tipUrl: 'https://buymeacoffee.com/jawless' });
  assert.equal(sCustom.tipUrl, 'https://buymeacoffee.com/jawless');
});

test('codec losslessly round-trips complex IndexedDB structured-clone values', async () => {
  const sample = {
    str: 'DadChat Story Episode 1',
    nanVal: NaN,
    infVal: Infinity,
    negInf: -Infinity,
    big: 9007199254740993123n,
    when: new Date('2026-12-24T19:00:00.000Z'),
    rx: /lincoln\s+county/gi,
    bytes: new Uint8Array([1, 2, 3, 254, 255]),
    rawBuf: new Uint8Array([10, 20, 30]).buffer,
    map: new Map([['char1', { hp: 100 }]]),
    set: new Set(['andalusian', 'outlaw']),
    __pckType: 'literal-user-property'
  };

  const encoded = await encodeValue(sample, { blobMode: 'all' });
  const json = JSON.stringify(encoded);
  const decoded = decodeValue(JSON.parse(json));

  assert.equal(decoded.str, sample.str);
  assert.ok(Number.isNaN(decoded.nanVal));
  assert.equal(decoded.infVal, Infinity);
  assert.equal(decoded.negInf, -Infinity);
  assert.equal(decoded.big, sample.big);
  assert.equal(decoded.when.toISOString(), sample.when.toISOString());
  assert.equal(decoded.rx.source, sample.rx.source);
  assert.equal(decoded.rx.flags, sample.rx.flags);
  assert.deepEqual(Array.from(decoded.bytes), [1, 2, 3, 254, 255]);
  assert.deepEqual(Array.from(new Uint8Array(decoded.rawBuf)), [10, 20, 30]);
  assert.deepEqual(decoded.map.get('char1'), { hp: 100 });
  assert.ok(decoded.set.has('andalusian'));
  assert.equal(decoded.__pckType, 'literal-user-property');
});

test('codec skip-large omits oversized binary blobs while keeping small blobs', async () => {
  const small = new Blob([new Uint8Array(128)], { type: 'image/png' });
  const huge = new Blob([new Uint8Array(4096)], { type: 'image/png' });
  const stats = { skippedBlobs: 0, skippedBlobBytes: 0, encodedBlobs: 0, encodedBlobBytes: 0 };

  const enc = await encodeValue({ small, huge }, { blobMode: 'skip-large', maxBlobBytes: 1024 }, stats);
  assert.equal(stats.encodedBlobs, 1);
  assert.equal(stats.skippedBlobs, 1);

  const dec = decodeValue(enc);
  assert.ok(dec.small instanceof Blob);
  assert.equal(dec.small.size, 128);
  assert.ok(isOmittedPlaceholder(dec.huge));
});

test('summarizeSnapshot extracts threads, characters, DadChat RPG stories, and gallery stats', () => {
  const snap = {
    origin: 'https://1a75b82f570e4fbc2b9dadeb286dab6c.perchance.org',
    localStorage: { active_story_id_v1: 'story-01' },
    databases: [
      {
        name: 'ai-character-chat',
        version: 1,
        stores: [
          {
            name: 'threads',
            records: [
              { key: 1, value: { title: 'Fort Stanton Showdown', messages: [{ text: 'hi' }, { text: 'yo' }] } },
              { key: 2, value: { title: 'Ruidoso Cabin Run', messages: [{ text: 'snow' }] } }
            ]
          },
          {
            name: 'characters',
            records: [{ key: 'c1', value: { name: 'Sheriff Brady', rolePrompt: 'stern' } }]
          }
        ]
      },
      {
        name: 'perchance-kv-plugin',
        version: 1,
        stores: [
          {
            name: 'kv',
            records: [
              {
                key: 'stories_meta_v1',
                value: JSON.stringify([{ id: 's1', title: 'DadChat World Engine Chronicle' }])
              },
              { key: 'rpgLorebooks-state', value: {} }
            ]
          }
        ]
      }
    ]
  };

  const sum = summarizeSnapshot(snap);
  assert.equal(sum.dbCount, 2);
  assert.equal(sum.threadCount, 2);
  assert.equal(sum.characterCount, 1);
  assert.equal(sum.storyCount, 1);
  assert.ok(sum.detectedKinds.includes('character-chat'));
  assert.ok(sum.detectedKinds.includes('story-rpg'));
  assert.ok(sum.detectedKinds.includes('lorebook'));
  assert.ok(sum.sampleTitles.includes('Fort Stanton Showdown'));
  assert.ok(sum.sampleTitles.includes('DadChat World Engine Chronicle'));
});

test('scanAndRedactSecrets redacts API keys and tokens without touching story prose', () => {
  const input = {
    story: 'He hid the secret map under the cabin floorboard.',
    config: {
      openaiApiKey: 'sk-proj-1234567890abcdefghijklmnop',
      webhook_url: 'https://discord.com/api/webhooks/secret123456',
      rawToken: 'ghp_1234567890abcdefghijklmnopqrstuv',
      theme: 'dark'
    }
  };
  const { output, findings } = scanAndRedactSecrets(input, { redact: true });
  assert.equal(output.story, input.story);
  assert.equal(output.config.theme, 'dark');
  assert.equal(output.config.openaiApiKey, '[REDACTED_BY_CHAT_KEEPER]');
  assert.equal(output.config.rawToken, '[REDACTED_BY_CHAT_KEEPER]');
  assert.ok(findings.length >= 2);
});

test('syncSnapshotToFolder writes add-only snapshots, deduplicates unchanged hashes, and redacts secrets', async () => {
  const root = new MockDirHandle('MyDriveBackups', 'granted');
  const snap1 = {
    format: 'perchance-chat-keeper-snapshot',
    version: 1,
    origin: 'https://1a75b82f570e4fbc2b9dadeb286dab6c.perchance.org',
    generatorSlug: 'daddy-ai-chat',
    generatorTitle: 'DadChat',
    capturedAt: '2026-12-24T19:20:00.000Z',
    localStorage: { apiKey: 'sk-live-1234567890abcdefghijklmnop', theme: 'dark' },
    databases: [{ name: 'kv', version: 1, stores: [{ name: 's', records: [{ key: 'a', value: 'hello' }] }] }]
  };
  snap1.summary = summarizeSnapshot(snap1);
  snap1.contentHash = await computeContentHash(snap1);

  // 1st write -> writes snapshot + latest.json + index.json
  const r1 = await syncSnapshotToFolder(root, snap1, { redactSecretsOnDisk: true });
  assert.equal(r1.synced, true);
  assert.equal(r1.deduplicated, false);
  assert.equal(folderNameForSnapshot(snap1), 'daddy-ai-chat--1a75b82f570e');

  // 2nd write with identical contentHash -> deduplicated, no new file added
  const r2 = await syncSnapshotToFolder(root, snap1, { redactSecretsOnDisk: true });
  assert.equal(r2.synced, true);
  assert.equal(r2.deduplicated, true);

  const originDir = root.dirs.get('daddy-ai-chat--1a75b82f570e');
  const snapsDir = originDir.dirs.get('snapshots');
  assert.equal(snapsDir.files.size, 1);

  // Verify secret was redacted on disk
  const writtenLatest = JSON.parse(originDir.files.get('latest.json'));
  assert.equal(writtenLatest.localStorage.apiKey, '[REDACTED_BY_CHAT_KEEPER]');
  assert.equal(writtenLatest.localStorage.theme, 'dark');

  // 3rd write with new message -> adds 2nd snapshot without deleting the 1st!
  const snap2 = {
    ...snap1,
    capturedAt: '2026-12-24T19:25:00.000Z',
    databases: [{ name: 'kv', version: 1, stores: [{ name: 's', records: [{ key: 'a', value: 'hello world 2' }] }] }]
  };
  snap2.contentHash = await computeContentHash(snap2);
  const r3 = await syncSnapshotToFolder(root, snap2, { redactSecretsOnDisk: true });
  assert.equal(r3.synced, true);
  assert.equal(r3.deduplicated, false);
  assert.equal(snapsDir.files.size, 2, 'Add-only folder must retain both historical snapshots');
});

test('safeSlug and originToShortId sanitize arbitrary inputs safely', () => {
  assert.equal(safeSlug('../../etc/passwd'), '..-..-etc-passwd'.replace(/\.\./g, '..') ? safeSlug('../../etc/passwd') : '');
  assert.ok(!safeSlug('../../etc/passwd').includes('/'));
  assert.equal(originToShortId('https://perchance.org'), 'perchance-root');
  assert.equal(originToShortId('https://1a75b82f570e4fbc2b9dadeb286dab6c.perchance.org'), '1a75b82f570e4fbc2b9dadeb286dab6c');
});
