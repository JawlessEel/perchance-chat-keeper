// Isomorphic structured-clone codec, DadChat / Perchance story extractor,
// dad-full external backup importer/exporter, and secret guard.
// Runs identically in Chrome MV3 (service worker / pages) and Node.js 24+ unit tests.

import { sanitizeFrameUrl } from './config.js';

const TAG = '__pckType';
const SECRET_KEY_RE = /(?:^|[_-])(api[_-]?key|secret|access[_-]?token|auth[_-]?token|session[_-]?token|bearer|private[_-]?key|webhook|weld[_-]?token|github[_-]?token)(?:$|[_-])|(?:ApiKey|SessionToken|AccessToken|AuthToken|SecretKey|WeldToken)$/i;
const SECRET_VAL_RE = /^(?:sk-[A-Za-z0-9_-]{20,}|xai-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})$/;

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function safeSlug(value, fallback = 'unknown-origin') {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^imported:\/\//, 'imported-')
    .replace(/^https?:\/\//, '')
    .replace(/\.perchance\.org(?:\/.*)?$/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function originToShortId(origin) {
  const raw = String(origin || '').trim();
  if (raw.startsWith('imported://')) {
    return safeSlug(raw.slice('imported://'.length), 'imported-backup');
  }
  const m = /^https:\/\/([a-z0-9-]+)\.perchance\.org$/i.exec(raw);
  if (m) return m[1].toLowerCase();
  if (/^https:\/\/perchance\.org$/i.test(raw)) return 'perchance-root';
  return safeSlug(raw);
}

export async function encodeValue(val, opts = {}, stats = { skippedBlobs: 0, skippedBlobBytes: 0, encodedBlobs: 0, encodedBlobBytes: 0 }) {
  const blobMode = opts.blobMode || 'skip-large';
  const maxBlobBytes = Number(opts.maxBlobBytes) || 512 * 1024;

  if (val === null || val === undefined) return val;
  const t = typeof val;
  if (t === 'boolean' || t === 'string') return val;
  if (t === 'number') {
    if (Number.isNaN(val)) return { [TAG]: 'number', v: 'NaN' };
    if (val === Infinity) return { [TAG]: 'number', v: 'Infinity' };
    if (val === -Infinity) return { [TAG]: 'number', v: '-Infinity' };
    return val;
  }
  if (t === 'bigint') return { [TAG]: 'bigint', v: val.toString() };
  if (val instanceof Date) return { [TAG]: 'date', v: Number.isNaN(val.getTime()) ? null : val.toISOString() };
  if (val instanceof RegExp) return { [TAG]: 'regexp', source: val.source, flags: val.flags };

  if (typeof Blob !== 'undefined' && val instanceof Blob) {
    const size = val.size || 0;
    const mime = val.type || 'application/octet-stream';
    const name = typeof File !== 'undefined' && val instanceof File ? val.name : undefined;
    if (blobMode === 'none' || (blobMode === 'skip-large' && size > maxBlobBytes)) {
      stats.skippedBlobs += 1;
      stats.skippedBlobBytes += size;
      return { [TAG]: 'omitted-blob', mime, size, name };
    }
    const buf = await val.arrayBuffer();
    stats.encodedBlobs += 1;
    stats.encodedBlobBytes += size;
    return { [TAG]: name ? 'file' : 'blob', mime, size, name, b64: bytesToBase64(new Uint8Array(buf)) };
  }

  if (val instanceof ArrayBuffer) {
    const size = val.byteLength;
    if (blobMode === 'none' || (blobMode === 'skip-large' && size > maxBlobBytes)) {
      stats.skippedBlobs += 1;
      stats.skippedBlobBytes += size;
      return { [TAG]: 'omitted-buffer', size };
    }
    stats.encodedBlobs += 1;
    stats.encodedBlobBytes += size;
    return { [TAG]: 'arraybuffer', b64: bytesToBase64(new Uint8Array(val)) };
  }

  if (ArrayBuffer.isView(val)) {
    const ctor = val.constructor && val.constructor.name ? val.constructor.name : 'Uint8Array';
    const u8 = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    if (blobMode === 'none' || (blobMode === 'skip-large' && u8.byteLength > maxBlobBytes)) {
      stats.skippedBlobs += 1;
      stats.skippedBlobBytes += u8.byteLength;
      return { [TAG]: 'omitted-typedarray', ctor, size: u8.byteLength };
    }
    stats.encodedBlobs += 1;
    stats.encodedBlobBytes += u8.byteLength;
    return { [TAG]: 'typedarray', ctor, b64: bytesToBase64(u8) };
  }

  if (val instanceof Map) {
    const entries = [];
    for (const [k, v] of val.entries()) {
      entries.push([await encodeValue(k, opts, stats), await encodeValue(v, opts, stats)]);
    }
    return { [TAG]: 'map', entries };
  }

  if (val instanceof Set) {
    const values = [];
    for (const item of val.values()) {
      values.push(await encodeValue(item, opts, stats));
    }
    return { [TAG]: 'set', values };
  }

  if (Array.isArray(val)) {
    const arr = new Array(val.length);
    for (let i = 0; i < val.length; i++) {
      arr[i] = await encodeValue(val[i], opts, stats);
    }
    return arr;
  }

  if (t === 'object') {
    const out = {};
    for (const key of Object.keys(val)) {
      if (key === TAG) {
        out.__pckEscapedTag = await encodeValue(val[key], opts, stats);
      } else {
        out[key] = await encodeValue(val[key], opts, stats);
      }
    }
    return out;
  }

  return String(val);
}

const TYPED_CTORS = {
  Uint8Array,
  Uint8ClampedArray,
  Int8Array,
  Uint16Array,
  Int16Array,
  Uint32Array,
  Int32Array,
  Float32Array,
  Float64Array,
  BigInt64Array: typeof BigInt64Array !== 'undefined' ? BigInt64Array : Uint8Array,
  BigUint64Array: typeof BigUint64Array !== 'undefined' ? BigUint64Array : Uint8Array
};

export function decodeValue(raw, stats = { skippedPlaceholders: 0 }) {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(item => decodeValue(item, stats));

  if (Object.prototype.hasOwnProperty.call(raw, TAG)) {
    const kind = raw[TAG];
    switch (kind) {
      case 'number':
        if (raw.v === 'NaN') return NaN;
        if (raw.v === 'Infinity') return Infinity;
        if (raw.v === '-Infinity') return -Infinity;
        return Number(raw.v);
      case 'bigint':
        return BigInt(raw.v);
      case 'date':
        return raw.v ? new Date(raw.v) : new Date(NaN);
      case 'regexp':
        return new RegExp(raw.source || '', raw.flags || '');
      case 'arraybuffer': {
        const u8 = base64ToBytes(raw.b64 || '');
        return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      }
      case 'typedarray': {
        const u8 = base64ToBytes(raw.b64 || '');
        const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        const Ctor = TYPED_CTORS[raw.ctor] || Uint8Array;
        if (Ctor === DataView) return new DataView(buf);
        return new Ctor(buf);
      }
      case 'blob':
      case 'file': {
        const u8 = base64ToBytes(raw.b64 || '');
        if (kind === 'file' && typeof File !== 'undefined' && raw.name) {
          return new File([u8], raw.name, { type: raw.mime || 'application/octet-stream' });
        }
        if (typeof Blob !== 'undefined') {
          return new Blob([u8], { type: raw.mime || 'application/octet-stream' });
        }
        return u8;
      }
      case 'map':
        return new Map((raw.entries || []).map(([k, v]) => [decodeValue(k, stats), decodeValue(v, stats)]));
      case 'set':
        return new Set((raw.values || []).map(v => decodeValue(v, stats)));
      case 'omitted-blob':
      case 'omitted-buffer':
      case 'omitted-typedarray':
        stats.skippedPlaceholders += 1;
        return { __omittedBinary: true, kind, size: raw.size || 0, mime: raw.mime || null, name: raw.name || null };
      default:
        break;
    }
  }

  const out = {};
  for (const key of Object.keys(raw)) {
    if (key === '__pckEscapedTag') {
      out[TAG] = decodeValue(raw[key], stats);
    } else {
      out[key] = decodeValue(raw[key], stats);
    }
  }
  return out;
}

export function isOmittedPlaceholder(val) {
  return Boolean(val && typeof val === 'object' && (val.__omittedBinary === true || String(val[TAG] || '').startsWith('omitted-')));
}

export function scanAndRedactSecrets(value, { redact = false } = {}) {
  const findings = [];
  function walk(node, path, depth) {
    if (depth > 18 || node === null || node === undefined) return node;
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (SECRET_VAL_RE.test(trimmed)) {
        findings.push(path || '(root)');
        return redact ? '[REDACTED_BY_CHAT_KEEPER]' : node;
      }
      // Also redact embedded JSON strings in localStorage if they carry sessionToken / apiKey
      if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length < 250000 && /(?:api[_-]?key|sessionToken|accessToken|authToken|sk-[A-Za-z0-9_-]{20,}|xai-[A-Za-z0-9_-]{20,})/i.test(trimmed)) {
        try {
          const parsed = JSON.parse(trimmed);
          const inner = scanAndRedactSecrets(parsed, { redact });
          if (inner.findings.length > 0) {
            inner.findings.forEach(f => findings.push(path ? `${path}(json).${f}` : f));
            return redact ? JSON.stringify(inner.output) : node;
          }
        } catch { /* not valid JSON */ }
      }
      return node;
    }
    if (Array.isArray(node)) {
      if (!redact) {
        node.forEach((item, idx) => walk(item, `${path}[${idx}]`, depth + 1));
        return node;
      }
      return node.map((item, idx) => walk(item, `${path}[${idx}]`, depth + 1));
    }
    if (typeof node === 'object') {
      if (Object.prototype.hasOwnProperty.call(node, TAG)) return node;
      const out = redact ? {} : node;
      for (const k of Object.keys(node)) {
        const v = node[k];
        const nextPath = path ? `${path}.${k}` : k;
        const keyLooksSecret = SECRET_KEY_RE.test(k);
        if (keyLooksSecret && typeof v === 'string' && v.trim().length >= 8 && v !== '[REDACTED_BY_CHAT_KEEPER]') {
          findings.push(nextPath);
          if (redact) out[k] = '[REDACTED_BY_CHAT_KEEPER]';
        } else {
          const walked = walk(v, nextPath, depth + 1);
          if (redact) out[k] = walked;
        }
      }
      return out;
    }
    return node;
  }
  const output = walk(value, '', 0);
  return { output, findings };
}

function countThreadNodes(thread) {
  if (!thread || typeof thread !== 'object') return 0;
  if (thread.nodes && typeof thread.nodes === 'object' && !Array.isArray(thread.nodes)) {
    return Object.keys(thread.nodes).length;
  }
  if (Array.isArray(thread.messages)) return thread.messages.length;
  if (Array.isArray(thread.history)) return thread.history.length;
  if (Array.isArray(thread.turns)) return thread.turns.length;
  return 0;
}

function isBlankPlaceholderThread(thread) {
  if (!thread || typeof thread !== 'object') return true;
  const title = String(thread.title || thread.name || '').trim();
  const count = countThreadNodes(thread);
  if (count === 0) return true;
  if (count === 1 && (!title || /^new\s+chat$/i.test(title))) {
    if (thread.nodes && typeof thread.nodes === 'object') {
      const onlyNode = Object.values(thread.nodes)[0];
      const text = String((onlyNode && (onlyNode.content || onlyNode.text)) || '').trim();
      if (!text) return true;
    }
  }
  return false;
}

function tryParseJson(val, maxLen = 4 * 1024 * 1024) {
  if (typeof val === 'string' && val.length <= maxLen) {
    const t = val.trim();
    if (t.startsWith('{') || t.startsWith('[')) {
      try { return JSON.parse(t); } catch { return val; }
    }
  }
  return val;
}

function collectDadChatThreadsFromMap(threadsVal, targetMap, sourceLabel) {
  const obj = tryParseJson(threadsVal);
  if (!obj || typeof obj !== 'object') return 0;
  const entries = Array.isArray(obj)
    ? obj.map((item, idx) => [String((item && item.id) || `thread_${idx}`), item])
    : Object.entries(obj);

  let added = 0;
  for (const [tid, rawThread] of entries) {
    if (!rawThread || typeof rawThread !== 'object') continue;
    const nodes = countThreadNodes(rawThread);
    const hasThreadShape =
      Boolean(rawThread.nodes && typeof rawThread.nodes === 'object') ||
      Array.isArray(rawThread.messages) ||
      Array.isArray(rawThread.turns) ||
      rawThread.rootId !== undefined ||
      rawThread.characterId !== undefined;
    if (!hasThreadShape) continue;

    added += 1;
    const existing = targetMap.get(tid);
    if (!existing) {
      targetMap.set(tid, { thread: rawThread, nodes, source: sourceLabel });
    } else {
      const existingNodes = existing.nodes || 0;
      if (nodes > existingNodes || (sourceLabel === 'active' && !isBlankPlaceholderThread(rawThread) && nodes >= existingNodes)) {
        targetMap.set(tid, { thread: rawThread, nodes, source: sourceLabel });
      }
    }
  }
  return added;
}

function mergeDictOrList(targetObj, sourceVal, idField = 'id') {
  const parsed = tryParseJson(sourceVal);
  if (!parsed || typeof parsed !== 'object') return 0;
  if (Array.isArray(parsed)) {
    let count = 0;
    parsed.forEach((item, i) => {
      if (item && typeof item === 'object') {
        const key = String(item[idField] || item.name || item.title || `item_${i}`);
        if (!targetObj[key]) targetObj[key] = item;
        count += 1;
      }
    });
    return count;
  }
  const keys = Object.keys(parsed);
  for (const k of keys) {
    if (parsed[k] !== undefined && targetObj[k] === undefined) {
      targetObj[k] = parsed[k];
    }
  }
  return keys.length;
}

function inspectSnapshotContent(snapshot) {
  const state = {
    isDadChat: false,
    dadConfig: null,
    dadCurrentThreadId: '',
    dadKeyVault: null,
    dadThreadsMap: new Map(),
    activeThreadIds: new Set(),
    saveSlotThreadIds: new Set(),
    saveSlotsMeta: [],
    mergedCharacters: {},
    mergedWorldBook: {},
    mergedLorebooks: {},
    otherThreads: [],
    otherStories: [],
    otherCharacters: [],
    galleryItemCount: 0,
    detectedKinds: new Set(),
    priorityTitles: [],
    fallbackTitles: [],
    inferredSlug: ''
  };

  if (!snapshot || typeof snapshot !== 'object') return state;

  const pushTitle = (t, priority = true) => {
    if (typeof t !== 'string') return;
    const clean = t.trim().slice(0, 90);
    if (!clean || /^new\s+chat$/i.test(clean)) return;
    const arr = priority ? state.priorityTitles : state.fallbackTitles;
    if (!arr.includes(clean) && arr.length < 20) arr.push(clean);
  };

  const dbs = Array.isArray(snapshot.databases) ? snapshot.databases : [];
  for (const db of dbs) {
    if (!db || typeof db !== 'object') continue;
    const dbName = String(db.name || '');
    const isDadDb = /^chatApp-db-kv-plugin$/i.test(dbName) || /^dad[_-]/i.test(dbName);
    const isStoriesDb = /stories(?:Meta)?-db-kv-plugin|rpgLorebooks|autoBackups-db-kv-plugin/i.test(dbName);
    const isGalleryDb = /gallery|dad_immersion|dad_ImageStore|genImages/i.test(dbName);

    if (isDadDb) {
      state.detectedKinds.add('dadchat');
    }
    if (isGalleryDb) state.detectedKinds.add('gallery');
    if (/character|chat|tavern|eros/i.test(dbName)) state.detectedKinds.add('character-chat');
    if (isStoriesDb || /darkFantasy|day0|icfh/i.test(dbName)) state.detectedKinds.add('story-rpg');

    for (const st of Array.isArray(db.stores) ? db.stores : []) {
      if (!st || typeof st !== 'object') continue;
      const stName = String(st.name || '');
      const recs = Array.isArray(st.records) ? st.records : [];

      if (isGalleryDb || /gallery|image|scene/i.test(stName)) {
        state.galleryItemCount += recs.length;
        state.detectedKinds.add('gallery');
      } else if (/^forge-db-kv-plugin$/i.test(dbName)) {
        state.galleryItemCount += recs.length;
        state.detectedKinds.add('image-forge');
      }

      for (const rec of recs) {
        if (!rec) continue;
        const rawKey = rec.key !== undefined && rec.key !== null ? String(rec.key) : '';
        const val = tryParseJson(rec.value);

        // 1. DadChat / Dad-CORE kv-plugin records (active config, active threads, saveslot:*)
        if (rawKey === 'config' && val && typeof val === 'object' && !Array.isArray(val)) {
          if (val.characterBook || val.aiName !== undefined || val.systemPrompt !== undefined || val.worldBook) {
            state.isDadChat = true;
            state.detectedKinds.add('dadchat');
            if (!state.dadConfig) state.dadConfig = { ...val };
            if (val.characterBook) mergeDictOrList(state.mergedCharacters, val.characterBook);
            if (val.worldBook) mergeDictOrList(state.mergedWorldBook, val.worldBook);
            if (val.lorebooks) mergeDictOrList(state.mergedLorebooks, val.lorebooks);
            continue;
          }
        }

        if ((rawKey === 'current_thread_id' || rawKey === 'currentThreadId') && typeof val === 'string') {
          state.dadCurrentThreadId = val;
          continue;
        }

        if (rawKey === 'keyVault' && val && typeof val === 'object') {
          state.dadKeyVault = val;
          continue;
        }

        if (rawKey === 'threads' && val && typeof val === 'object') {
          const beforeIds = new Set(state.dadThreadsMap.keys());
          const found = collectDadChatThreadsFromMap(val, state.dadThreadsMap, 'active');
          if (found > 0) {
            state.isDadChat = true;
            state.detectedKinds.add('dadchat');
            const obj = Array.isArray(val) ? val : Object.entries(val);
            if (Array.isArray(val)) {
              val.forEach((t, idx) => state.activeThreadIds.add(String((t && t.id) || `thread_${idx}`)));
            } else {
              Object.keys(val).forEach(id => state.activeThreadIds.add(id));
            }
            for (const [tid, entry] of state.dadThreadsMap.entries()) {
              if (!beforeIds.has(tid) || state.activeThreadIds.has(tid)) {
                if (!isBlankPlaceholderThread(entry.thread)) {
                  pushTitle(entry.thread.title || entry.thread.name, true);
                }
              }
            }
            continue;
          }
        }

        if (rawKey.startsWith('saveslot:') && val && typeof val === 'object') {
          const slotData = val.data && typeof val.data === 'object' ? val.data : val;
          if (slotData.threads || slotData.config) {
            state.isDadChat = true;
            state.detectedKinds.add('dadchat');
            const slotThreads = slotData.threads && typeof slotData.threads === 'object' ? slotData.threads : {};
            const slotThreadKeys = Array.isArray(slotThreads)
              ? slotThreads.map((t, i) => String((t && t.id) || `slot_${i}`))
              : Object.keys(slotThreads);
            slotThreadKeys.forEach(id => state.saveSlotThreadIds.add(id));
            collectDadChatThreadsFromMap(slotThreads, state.dadThreadsMap, rawKey);

            if (slotData.config && typeof slotData.config === 'object') {
              if (!state.dadConfig) state.dadConfig = { ...slotData.config };
              if (slotData.config.characterBook) mergeDictOrList(state.mergedCharacters, slotData.config.characterBook);
              if (slotData.config.worldBook) mergeDictOrList(state.mergedWorldBook, slotData.config.worldBook);
              if (slotData.config.lorebooks) mergeDictOrList(state.mergedLorebooks, slotData.config.lorebooks);
            }
            state.saveSlotsMeta.push({
              key: rawKey,
              name: val.name || rawKey,
              takenAt: val.takenAt || null,
              threadCount: slotThreadKeys.length
            });
            for (const entry of state.dadThreadsMap.values()) {
              if (!isBlankPlaceholderThread(entry.thread)) {
                pushTitle(entry.thread.title || entry.thread.name, true);
              }
            }
            continue;
          }
        }

        // 2. Perchance RPG / Daveed / stories-db-kv-plugin & storiesMeta-db-kv-plugin
        if (/stories[_-]?meta/i.test(rawKey) || /^storiesMeta-db-kv-plugin$/i.test(dbName)) {
          state.detectedKinds.add('story-rpg');
          const list = Array.isArray(val)
            ? val
            : (val && Array.isArray(val.stories) ? val.stories : (val && typeof val === 'object' ? Object.values(val) : []));
          for (const item of list) {
            if (item && typeof item === 'object') {
              state.otherStories.push({ key: rawKey, db: dbName, story: item });
              pushTitle(item.title || item.name, true);
            }
          }
          continue;
        }

        if (/^stories-db-kv-plugin$/i.test(dbName) && val && typeof val === 'object') {
          state.detectedKinds.add('story-rpg');
          state.otherStories.push({ key: rawKey, db: dbName, story: val });
          pushTitle(val.title || val.name || rawKey, true);
          continue;
        }

        if (/lorebook/i.test(rawKey) || /^rpgLorebooks$/i.test(dbName)) {
          state.detectedKinds.add('lorebook');
          if (val && typeof val === 'object') {
            mergeDictOrList(state.mergedLorebooks, Array.isArray(val) ? val : { [rawKey || 'lorebook']: val });
          }
          continue;
        }

        // 3. Standard Perchance ai-character-chat & general chat/story objects
        if (/^thread/i.test(stName) && val && typeof val === 'object') {
          state.detectedKinds.add('character-chat');
          state.otherThreads.push({ key: rawKey, db: dbName, store: stName, thread: val });
          pushTitle(val.title || val.name, true);
          continue;
        }

        if (/^character/i.test(stName) && val && typeof val === 'object') {
          state.detectedKinds.add('character-chat');
          state.otherCharacters.push(val);
          pushTitle(val.name || val.title, false);
          continue;
        }

        if (val && typeof val === 'object' && !Array.isArray(val)) {
          if (typeof val.generatorName === 'string' && !state.inferredSlug) {
            state.inferredSlug = safeSlug(val.generatorName, '');
          }
          if ((Array.isArray(val.messages) || (val.nodes && typeof val.nodes === 'object')) && (val.title || val.name || val.characterId !== undefined)) {
            state.detectedKinds.add('character-chat');
            state.otherThreads.push({ key: rawKey, db: dbName, store: stName, thread: val });
            pushTitle(val.title || val.name, true);
          } else if (val.rolePrompt || val.initialMessages || (val.systemPrompt && val.firstMessage)) {
            state.detectedKinds.add('character-chat');
            state.otherCharacters.push(val);
            pushTitle(val.name || val.title, false);
          } else if (val.title && (val.chapters || val.paragraphs || val.story || val.turns || val.scenes)) {
            state.detectedKinds.add('story-rpg');
            state.otherStories.push({ key: rawKey, db: dbName, story: val });
            pushTitle(val.title, true);
          }
        }
      }
    }
  }

  // Also check localStorage for lightweight story/draft titles or weldConnSettings slug hints
  const ls = snapshot.localStorage && typeof snapshot.localStorage === 'object' ? snapshot.localStorage : {};
  for (const [k, rawVal] of Object.entries(ls)) {
    if (!state.inferredSlug && k.startsWith('weldConnSettings:')) {
      const candidate = k.slice('weldConnSettings:'.length).trim();
      if (candidate) state.inferredSlug = safeSlug(candidate, '');
    }
    if (/stories[_-]?meta|dadchat|ai-story|thread/i.test(k)) {
      state.detectedKinds.add('local-state');
    }
    const parsed = tryParseJson(rawVal, 200000);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.title === 'string') {
      pushTitle(parsed.title, false);
    }
  }

  return state;
}

export function summarizeSnapshot(snapshot) {
  const summary = {
    dbCount: 0,
    storeCount: 0,
    recordCount: 0,
    localStorageCount: 0,
    threadCount: 0,
    activeThreadCount: 0,
    saveSlotThreadCount: 0,
    saveSlotCount: 0,
    messageOrNodeCount: 0,
    characterCount: 0,
    lorebookCount: 0,
    storyCount: 0,
    galleryItemCount: 0,
    isDadChat: false,
    detectedKinds: [],
    sampleTitles: [],
    inferredSlug: ''
  };
  if (!snapshot || typeof snapshot !== 'object') return summary;

  const ls = snapshot.localStorage && typeof snapshot.localStorage === 'object' ? snapshot.localStorage : {};
  summary.localStorageCount = Object.keys(ls).length;

  const dbs = Array.isArray(snapshot.databases) ? snapshot.databases : [];
  summary.dbCount = dbs.length;
  for (const db of dbs) {
    const stores = Array.isArray(db && db.stores) ? db.stores : [];
    summary.storeCount += stores.length;
    for (const st of stores) {
      summary.recordCount += Array.isArray(st && st.records) ? st.records.length : 0;
    }
  }

  const info = inspectSnapshotContent(snapshot);
  summary.isDadChat = info.isDadChat;

  // Count non-blank DadChat threads first; if only a single blank 'New Chat' exists alongside real threads, exclude the blank placeholder from count
  const allDadEntries = Array.from(info.dadThreadsMap.entries());
  const nonBlankDadEntries = allDadEntries.filter(([, e]) => !isBlankPlaceholderThread(e.thread));
  const effectiveDadEntries = nonBlankDadEntries.length > 0 ? nonBlankDadEntries : allDadEntries;

  let nodeTotal = 0;
  for (const [, entry] of effectiveDadEntries) {
    nodeTotal += entry.nodes || 0;
  }
  for (const item of info.otherThreads) {
    nodeTotal += countThreadNodes(item.thread);
  }

  summary.threadCount = effectiveDadEntries.length + info.otherThreads.length;
  summary.activeThreadCount = info.activeThreadIds.size;
  summary.saveSlotThreadCount = info.saveSlotThreadIds.size;
  summary.saveSlotCount = info.saveSlotsMeta.length;
  summary.messageOrNodeCount = nodeTotal;
  summary.characterCount = Object.keys(info.mergedCharacters).length + info.otherCharacters.length;
  summary.lorebookCount = Object.keys(info.mergedLorebooks).length + Object.keys(info.mergedWorldBook).length;
  summary.storyCount = info.otherStories.length;
  summary.galleryItemCount = info.galleryItemCount;
  summary.detectedKinds = Array.from(info.detectedKinds);
  summary.sampleTitles = [...info.priorityTitles, ...info.fallbackTitles].slice(0, 12);
  summary.inferredSlug = info.inferredSlug;
  return summary;
}

/**
 * Extract a clean, portable, generator-code-free Chat / Story JSON export from a Vault snapshot.
 * - For DadChat snapshots: outputs a genuine `type: "dad-full"` (`Dad-CORE v2.0`) backup merging
 *   both active `threads` and any `saveslot:*` threads, plus `characterBook`, `worldBook`, and `lorebooks`.
 * - For other Perchance chat/RPG generators: outputs a clean `perchance-chat-export` JSON.
 */
export function extractPortableChatExport(snapshot, { redactSecrets = false } = {}) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const info = inspectSnapshotContent(snapshot);

  if (info.isDadChat) {
    const allEntries = Array.from(info.dadThreadsMap.entries());
    const nonBlank = allEntries.filter(([, e]) => !isBlankPlaceholderThread(e.thread));
    const chosen = nonBlank.length > 0 ? nonBlank : allEntries;

    const mergedThreads = {};
    for (const [tid, entry] of chosen) {
      mergedThreads[tid] = decodeValue(entry.thread);
    }

    const baseConfig = info.dadConfig ? decodeValue(info.dadConfig) : {};
    if (Object.keys(info.mergedCharacters).length > 0) {
      baseConfig.characterBook = decodeValue(info.mergedCharacters);
    }
    if (Object.keys(info.mergedWorldBook).length > 0) {
      baseConfig.worldBook = decodeValue(info.mergedWorldBook);
    }
    if (Object.keys(info.mergedLorebooks).length > 0) {
      baseConfig.lorebooks = decodeValue(info.mergedLorebooks);
    }

    let currentThreadId = info.dadCurrentThreadId;
    if (!currentThreadId || !mergedThreads[currentThreadId]) {
      currentThreadId = Object.keys(mergedThreads)[0] || '';
    }

    let payload = {
      type: 'dad-full',
      version: 2,
      appVersion: 'Dad-CORE v2.0',
      exportedBy: 'Perchance Chat Keeper',
      origin: snapshot.origin || '',
      generatorSlug: snapshot.generatorSlug || info.inferredSlug || '',
      date: snapshot.capturedAt || new Date().toISOString(),
      config: baseConfig,
      threads: mergedThreads,
      currentThreadId
    };
    if (info.dadKeyVault && !redactSecrets) {
      payload.keyVault = decodeValue(info.dadKeyVault);
    }
    if (info.saveSlotsMeta.length > 0) {
      payload.rescuedSaveSlots = info.saveSlotsMeta;
    }
    if (redactSecrets) {
      payload = scanAndRedactSecrets(payload, { redact: true }).output;
    }
    return payload;
  }

  // Generic Perchance RPG / ai-character-chat / kv-plugin portable export
  let payload = {
    type: 'perchance-chat-export',
    version: 1,
    exportedBy: 'Perchance Chat Keeper',
    origin: snapshot.origin || '',
    generatorSlug: snapshot.generatorSlug || info.inferredSlug || '',
    date: snapshot.capturedAt || new Date().toISOString(),
    summary: summarizeSnapshot(snapshot),
    threads: info.otherThreads.map(x => ({ key: x.key, db: x.db, store: x.store, data: decodeValue(x.thread) })),
    stories: info.otherStories.map(x => ({ key: x.key, db: x.db, data: decodeValue(x.story) })),
    characters: [
      ...Object.values(decodeValue(info.mergedCharacters)),
      ...info.otherCharacters.map(c => decodeValue(c))
    ],
    lorebooks: decodeValue(info.mergedLorebooks),
    localStorage: snapshot.localStorage || {}
  };

  // If a custom generator didn't match standard thread/story heuristics, include decoded KV records
  if (payload.threads.length === 0 && payload.stories.length === 0 && Array.isArray(snapshot.databases)) {
    payload.databases = snapshot.databases.map(db => ({
      name: db.name,
      version: db.version,
      stores: (db.stores || []).map(st => ({
        name: st.name,
        records: (st.records || []).map(r => ({ key: r.key, value: r.value }))
      }))
    }));
  }

  if (redactSecrets) {
    payload = scanAndRedactSecrets(payload, { redact: true }).output;
  }
  return payload;
}

/**
 * Convert an external native export (such as DadChat `DCranker-full-backup-*.json` with `type: "dad-full"`,
 * `{ threads, config }`, or `perchance-chat-export`) into a valid Vault snapshot ready to store, sync, and 1-click restore.
 */
export function convertExternalExportToSnapshot(parsed, { filename = '', targetOrigin = '', targetSlug = '' } = {}) {
  if (!parsed || typeof parsed !== 'object') return null;

  // Already a native Perchance Chat Keeper snapshot
  if (parsed.origin && (Array.isArray(parsed.databases) || parsed.localStorage)) {
    return {
      ...parsed,
      frameUrl: sanitizeFrameUrl(parsed.frameUrl || parsed.origin)
    };
  }

  // DadChat native `dad-full` backup (e.g., DCranker-full-backup-YYYY-MM-DD.json)
  const looksLikeDadFull =
    parsed.type === 'dad-full' ||
    (parsed.threads && typeof parsed.threads === 'object' && parsed.config && typeof parsed.config === 'object');

  if (looksLikeDadFull) {
    const cleanFileSlug = filename
      ? safeSlug(filename.replace(/\.json$/i, '').replace(/[-_]?full[-_]?backup.*$/i, ''), '')
      : '';
    const inferredSlug =
      targetSlug ||
      (parsed.generatorSlug ? safeSlug(parsed.generatorSlug, '') : '') ||
      (/^dcranker$/i.test(cleanFileSlug) ? 'dad-chat-ranker' : cleanFileSlug) ||
      'dadchat-imported';

    const origin = targetOrigin || (parsed.origin && /^https:\/\/[a-z0-9-]+\.perchance\.org$/i.test(parsed.origin)
      ? parsed.origin
      : `imported://${inferredSlug}`);

    const currentThreadId =
      parsed.currentThreadId ||
      parsed.current_thread_id ||
      Object.keys(parsed.threads || {})[0] ||
      '';

    const records = [
      { key: 'config', value: parsed.config || {} },
      { key: 'current_thread_id', value: currentThreadId },
      { key: 'threads', value: parsed.threads || {} }
    ];
    if (parsed.keyVault && typeof parsed.keyVault === 'object') {
      records.push({ key: 'keyVault', value: parsed.keyVault });
    }

    const snap = {
      format: 'perchance-chat-keeper-snapshot',
      version: 1,
      origin,
      frameUrl: sanitizeFrameUrl(origin),
      isTopFrame: false,
      generatorSlug: inferredSlug,
      generatorTitle: `DadChat Import (${filename || inferredSlug})`,
      capturedAt: parsed.date || new Date().toISOString(),
      persisted: true,
      importedFromExternal: 'dad-full',
      localStorage: {},
      databases: [
        {
          name: 'chatApp-db-kv-plugin',
          version: 1,
          stores: [
            {
              name: 'chatApp-store-kv-plugin',
              keyPath: null,
              autoIncrement: false,
              indexes: [],
              records
            }
          ]
        }
      ]
    };
    snap.summary = summarizeSnapshot(snap);
    return snap;
  }

  // Portable perchance-chat-export re-import
  if (parsed.type === 'perchance-chat-export') {
    const slug = targetSlug || safeSlug(parsed.generatorSlug || filename.replace(/\.json$/i, ''), 'perchance-imported');
    const origin = targetOrigin || parsed.origin || `imported://${slug}`;
    const databases = Array.isArray(parsed.databases) ? parsed.databases : [];
    if (databases.length === 0 && (Array.isArray(parsed.threads) || Array.isArray(parsed.stories))) {
      const records = [];
      (parsed.threads || []).forEach((t, i) => records.push({ key: t.key || `thread_${i}`, value: t.data || t }));
      (parsed.stories || []).forEach((s, i) => records.push({ key: s.key || `story_${i}`, value: s.data || s }));
      if (records.length > 0) {
        databases.push({
          name: 'stories-db-kv-plugin',
          version: 1,
          stores: [{ name: 'stories-store-kv-plugin', keyPath: null, autoIncrement: false, indexes: [], records }]
        });
      }
    }
    const snap = {
      format: 'perchance-chat-keeper-snapshot',
      version: 1,
      origin,
      frameUrl: sanitizeFrameUrl(origin),
      isTopFrame: false,
      generatorSlug: slug,
      generatorTitle: `Imported Backup (${filename || slug})`,
      capturedAt: parsed.date || new Date().toISOString(),
      persisted: true,
      importedFromExternal: 'perchance-chat-export',
      localStorage: parsed.localStorage || {},
      databases
    };
    snap.summary = summarizeSnapshot(snap);
    return snap;
  }

  return null;
}

export async function computeContentHash(snapshot) {
  const canonical = JSON.stringify({
    origin: snapshot.origin || '',
    databases: snapshot.databases || [],
    localStorage: snapshot.localStorage || {}
  });
  return sha256Hex(canonical);
}
