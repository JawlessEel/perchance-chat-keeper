import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SETTINGS,
  isRuntimeGeneratorOrigin,
  normalizeSettings,
  sanitizeFrameUrl
} from '../src/config.js';
import {
  computeContentHash,
  convertExternalExportToSnapshot,
  decodeValue,
  encodeValue,
  extractPortableChatExport,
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
  assert.equal(m.version, '1.1.1');
  assert.ok(m.description.length <= 132, `CWS description must be <= 132 chars, got ${m.description.length}`);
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
  assert.equal(s.includeEditorDrafts, false);
  assert.equal(s.tipLabel, 'Buy Me a Coffee');
  assert.equal(s.tipUrl, 'https://ko-fi.com/jawless');
  assert.equal(DEFAULT_SETTINGS.tipUrl, 'https://ko-fi.com/jawless');

  const sLegacy = normalizeSettings({ tipUrl: 'https://ko-fi.com/' });
  assert.equal(sLegacy.tipUrl, 'https://ko-fi.com/jawless');

  const sCustom = normalizeSettings({ tipUrl: 'https://buymeacoffee.com/jawless' });
  assert.equal(sCustom.tipUrl, 'https://buymeacoffee.com/jawless');
});

test('isRuntimeGeneratorOrigin filters editor root and utility subdomains; sanitizeFrameUrl strips hashes', () => {
  assert.equal(isRuntimeGeneratorOrigin('https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org'), true);
  assert.equal(isRuntimeGeneratorOrigin('imported://dad-chat-ranker'), true);
  assert.equal(isRuntimeGeneratorOrigin('https://perchance.org'), false);
  assert.equal(isRuntimeGeneratorOrigin('https://perchance.org', { includeEditorDrafts: true }), true);
  assert.equal(isRuntimeGeneratorOrigin('https://upload.perchance.org', { includeEditorDrafts: true }), false);
  assert.equal(isRuntimeGeneratorOrigin('https://comments-plugin.perchance.org'), false);
  assert.equal(isRuntimeGeneratorOrigin('https://ads.perchance.org'), false);

  assert.equal(
    sanitizeFrameUrl('https://upload.perchance.org/embed#{"sessionToken":"do-not-save"}'),
    'https://upload.perchance.org/embed'
  );
  assert.equal(
    sanitizeFrameUrl('https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org/dad-chat-ranker?foo=1#bar'),
    'https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org/dad-chat-ranker'
  );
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

test('DadChat chatApp-db-kv-plugin extracts both active threads and saveslot:* stories into genuine dad-full JSON', () => {
  const dadSnap = {
    origin: 'https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org',
    generatorSlug: 'dad-chat-ranker',
    capturedAt: '2026-12-24T21:00:00.000Z',
    localStorage: {},
    databases: [
      {
        name: 'chatApp-db-kv-plugin',
        version: 1,
        stores: [
          {
            name: 'chatApp-store-kv-plugin',
            records: [
              {
                key: 'config',
                value: {
                  aiName: 'Mara',
                  characterBook: { c_active: { id: 'c_active', name: 'Mara Jade' } },
                  worldBook: { w1: { id: 'w1', title: 'Outer Rim' } },
                  lorebooks: { l1: { id: 'l1', title: 'Smugglers Code' } }
                }
              },
              { key: 'current_thread_id', value: 't_blank' },
              {
                key: 'threads',
                value: {
                  t_blank: { id: 't_blank', title: 'New Chat', rootId: 'n0', nodes: { n0: { content: '' } } },
                  t_live: {
                    id: 't_live',
                    title: 'The Camaro Offer',
                    rootId: 'n1',
                    nodes: { n1: { content: 'Engine idle' }, n2: { content: 'Headers roar' } }
                  }
                }
              },
              {
                key: 'saveslot:slot_mv3mhiw5',
                value: {
                  version: 1,
                  name: 'Save 10/11/2026',
                  takenAt: '2026-10-11T09:30:27.000Z',
                  data: {
                    config: {
                      characterBook: {
                        c_slot1: { id: 'c_slot1', name: 'Talon Karrde' },
                        c_slot2: { id: 'c_slot2', name: 'Booster Terrik' }
                      }
                    },
                    threads: {
                      t_slot_a: {
                        id: 't_slot_a',
                        title: 'Mara Tanker Girl Outfit',
                        rootId: 's1',
                        nodes: { s1: { content: 'Scene 1' }, s2: { content: 'Scene 2' }, s3: { content: 'Scene 3' } }
                      },
                      t_slot_b: {
                        id: 't_slot_b',
                        title: 'Aftermath at the Warehouses',
                        rootId: 'w1',
                        nodes: { w1: { content: 'Warehouse entry' } }
                      }
                    }
                  }
                }
              }
            ]
          }
        ]
      }
    ]
  };

  const sum = summarizeSnapshot(dadSnap);
  assert.equal(sum.isDadChat, true);
  assert.equal(sum.threadCount, 3, 'Should count 1 non-blank active thread + 2 save-slot threads and drop blank New Chat');
  assert.equal(sum.saveSlotCount, 1);
  assert.equal(sum.messageOrNodeCount, 6);
  assert.equal(sum.characterCount, 3);
  assert.equal(sum.lorebookCount, 2);
  assert.ok(sum.sampleTitles.includes('The Camaro Offer'));
  assert.ok(sum.sampleTitles.includes('Mara Tanker Girl Outfit'));

  const dadFull = extractPortableChatExport(dadSnap);
  assert.equal(dadFull.type, 'dad-full');
  assert.equal(dadFull.appVersion, 'Dad-CORE v2.0');
  assert.deepEqual(Object.keys(dadFull.threads).sort(), ['t_live', 't_slot_a', 't_slot_b']);
  assert.equal(Object.keys(dadFull.config.characterBook).length, 3);
  assert.equal(dadFull.currentThreadId, 't_live');
});

test('convertExternalExportToSnapshot imports native DadChat dad-full backup JSON cleanly', () => {
  const nativeDadExport = {
    type: 'dad-full',
    version: 2,
    appVersion: 'Dad-CORE v2.0',
    date: '2026-12-25T02-59-48Z',
    currentThreadId: 'th_1',
    config: {
      characterBook: {
        ch1: { id: 'ch1', name: 'Ahsoka' },
        ch2: { id: 'ch2', name: 'Rex' }
      },
      worldBook: { wb1: { title: 'Coruscant' } },
      lorebooks: {}
    },
    threads: {
      th_1: { id: 'th_1', title: 'Canyon Ambush', rootId: 'r1', nodes: { r1: { content: 'Ambush!' }, r2: { content: 'Cover!' } } },
      th_2: { id: 'th_2', title: 'Parking Lot Standoff', rootId: 'r3', nodes: { r3: { content: 'Draw!' } } }
    }
  };

  const importedSnap = convertExternalExportToSnapshot(nativeDadExport, {
    filename: 'DCranker-full-backup-2026-12-25T02-59-48.json'
  });
  assert.ok(importedSnap);
  assert.equal(importedSnap.generatorSlug, 'dad-chat-ranker');
  assert.equal(importedSnap.origin, 'imported://dad-chat-ranker');
  assert.equal(importedSnap.summary.isDadChat, true);
  assert.equal(importedSnap.summary.threadCount, 2);
  assert.equal(importedSnap.summary.characterCount, 2);

  const reExported = extractPortableChatExport(importedSnap);
  assert.equal(reExported.type, 'dad-full');
  assert.equal(Object.keys(reExported.threads).length, 2);
});

test('scanAndRedactSecrets redacts API keys and embedded JSON sessionTokens without touching story prose', () => {
  const input = {
    story: 'He hid the secret map under the cabin floorboard.',
    localStorage: {
      userAuth: JSON.stringify({ user: 'jawless', sessionToken: 'tok_1234567890abcdef' })
    },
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
  assert.equal(JSON.parse(output.localStorage.userAuth).sessionToken, '[REDACTED_BY_CHAT_KEEPER]');
  assert.ok(findings.length >= 3);
});

test('syncSnapshotToFolder writes add-only snapshots, chats-latest.json, deduplicates hashes, and strips frameUrl hashes', async () => {
  const root = new MockDirHandle('MyDriveBackups', 'granted');
  const snap1 = {
    format: 'perchance-chat-keeper-snapshot',
    version: 1,
    origin: 'https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org',
    frameUrl: 'https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org/embed#secretFragment',
    generatorSlug: 'dad-chat-ranker',
    generatorTitle: 'DadChat Ranker',
    capturedAt: '2026-12-24T19:20:00.000Z',
    localStorage: { apiKey: 'sk-live-1234567890abcdefghijklmnop', theme: 'dark' },
    databases: [
      {
        name: 'chatApp-db-kv-plugin',
        version: 1,
        stores: [
          {
            name: 'chatApp-store-kv-plugin',
            records: [
              { key: 'config', value: { characterBook: { c1: { name: 'Mara' } } } },
              { key: 'threads', value: { t1: { title: 'Yacht songs and weed', nodes: { n1: { content: 'Track 1' } } } } }
            ]
          }
        ]
      }
    ]
  };
  snap1.summary = summarizeSnapshot(snap1);
  snap1.contentHash = await computeContentHash(snap1);

  // 1st write -> writes snapshot + latest.json + chats-latest.json + index.json
  const r1 = await syncSnapshotToFolder(root, snap1, { redactSecretsOnDisk: true });
  assert.equal(r1.synced, true);
  assert.equal(r1.deduplicated, false);
  assert.equal(folderNameForSnapshot(snap1), 'dad-chat-ranker--6788bc92b7dc');

  const originDir = root.dirs.get('dad-chat-ranker--6788bc92b7dc');
  assert.ok(originDir.files.has('chats-latest.json'), 'Should automatically write clean chats-latest.json');
  const chatsLatest = JSON.parse(originDir.files.get('chats-latest.json'));
  assert.equal(chatsLatest.type, 'dad-full');
  assert.ok(chatsLatest.threads.t1);

  const writtenLatest = JSON.parse(originDir.files.get('latest.json'));
  assert.equal(writtenLatest.frameUrl, 'https://6788bc92b7dc8cdabc02ca7445cb1f46.perchance.org/embed');
  assert.equal(writtenLatest.localStorage.apiKey, '[REDACTED_BY_CHAT_KEEPER]');
  assert.equal(writtenLatest.localStorage.theme, 'dark');

  // 2nd write with identical contentHash -> deduplicated, no new snapshot file added
  const r2 = await syncSnapshotToFolder(root, snap1, { redactSecretsOnDisk: true });
  assert.equal(r2.synced, true);
  assert.equal(r2.deduplicated, true);

  const snapsDir = originDir.dirs.get('snapshots');
  assert.equal(snapsDir.files.size, 1);

  // 3rd write with new message -> adds 2nd snapshot without deleting the 1st!
  const snap2 = {
    ...snap1,
    capturedAt: '2026-12-24T19:25:00.000Z',
    databases: [
      {
        name: 'chatApp-db-kv-plugin',
        version: 1,
        stores: [
          {
            name: 'chatApp-store-kv-plugin',
            records: [
              { key: 'config', value: { characterBook: { c1: { name: 'Mara' } } } },
              {
                key: 'threads',
                value: {
                  t1: {
                    title: 'Yacht songs and weed',
                    nodes: { n1: { content: 'Track 1' }, n2: { content: 'Track 2' } }
                  }
                }
              }
            ]
          }
        ]
      }
    ]
  };
  snap2.summary = summarizeSnapshot(snap2);
  snap2.contentHash = await computeContentHash(snap2);
  const r3 = await syncSnapshotToFolder(root, snap2, { redactSecretsOnDisk: true });
  assert.equal(r3.synced, true);
  assert.equal(r3.deduplicated, false);
  assert.equal(snapsDir.files.size, 2, 'Add-only folder must retain both historical snapshots');
});

test('safeSlug and originToShortId sanitize arbitrary inputs safely', () => {
  assert.ok(!safeSlug('../../etc/passwd').includes('/'));
  assert.equal(originToShortId('https://perchance.org'), 'perchance-root');
  assert.equal(originToShortId('imported://dad-chat-ranker'), 'dad-chat-ranker');
  assert.equal(originToShortId('https://1a75b82f570e4fbc2b9dadeb286dab6c.perchance.org'), '1a75b82f570e4fbc2b9dadeb286dab6c');
});
