// Isomorphic structured-clone codec, Perchance metadata inspector, and secret guard.
// Runs identically in Chrome MV3 (service worker / pages) and Node.js 24+ unit tests.

const TAG = '__pckType';
const SECRET_KEY_RE = /(?:^|[_-])(api[_-]?key|secret|access[_-]?token|auth[_-]?token|bearer|private[_-]?key|webhook)(?:$|[_-])/i;
const SECRET_VAL_RE = /^(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,})$/;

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
    .replace(/^https?:\/\//, '')
    .replace(/\.perchance\.org(?:\/.*)?$/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function originToShortId(origin) {
  const m = /^https:\/\/([a-z0-9-]+)\.perchance\.org$/i.exec(String(origin || '').trim());
  if (m) return m[1].toLowerCase();
  if (/^https:\/\/perchance\.org$/i.test(String(origin || '').trim())) return 'perchance-root';
  return safeSlug(origin);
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
    if (depth > 14 || node === null || node === undefined) return node;
    if (typeof node === 'string') {
      if (SECRET_VAL_RE.test(node.trim())) {
        findings.push(path || '(root)');
        return redact ? '[REDACTED_BY_CHAT_KEEPER]' : node;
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

export function summarizeSnapshot(snapshot) {
  const summary = {
    dbCount: 0,
    storeCount: 0,
    recordCount: 0,
    localStorageCount: 0,
    threadCount: 0,
    characterCount: 0,
    storyCount: 0,
    galleryItemCount: 0,
    detectedKinds: [],
    sampleTitles: [],
    inferredSlug: ''
  };
  if (!snapshot || typeof snapshot !== 'object') return summary;

  const kinds = new Set();
  const titles = new Set();
  const ls = snapshot.localStorage && typeof snapshot.localStorage === 'object' ? snapshot.localStorage : {};
  summary.localStorageCount = Object.keys(ls).length;

  const dbs = Array.isArray(snapshot.databases) ? snapshot.databases : [];
  summary.dbCount = dbs.length;

  const addTitle = t => {
    if (typeof t === 'string') {
      const clean = t.trim().slice(0, 80);
      if (clean && titles.size < 12) titles.add(clean);
    }
  };

  for (const db of dbs) {
    if (!db || typeof db !== 'object') continue;
    const dbName = String(db.name || '');
    if (/gallery/i.test(dbName)) kinds.add('gallery');
    if (/character|chat/i.test(dbName)) kinds.add('character-chat');
    if (/kv-plugin|keyval|forage/i.test(dbName)) kinds.add('kv-store');

    const stores = Array.isArray(db.stores) ? db.stores : [];
    summary.storeCount += stores.length;

    for (const st of stores) {
      if (!st || typeof st !== 'object') continue;
      const stName = String(st.name || '');
      const recs = Array.isArray(st.records) ? st.records : [];
      summary.recordCount += recs.length;

      if (/thread/i.test(stName)) {
        kinds.add('character-chat');
        summary.threadCount += recs.length;
      } else if (/character/i.test(stName)) {
        kinds.add('character-chat');
        summary.characterCount += recs.length;
      } else if (/gallery|image/i.test(stName) || /gallery/i.test(dbName)) {
        kinds.add('gallery');
        summary.galleryItemCount += recs.length;
      }

      for (const rec of recs.slice(0, 200)) {
        const k = String(rec && rec.key !== undefined ? rec.key : '');
        let v = rec ? rec.value : null;
        if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('[')) && v.length < 512000) {
          try { v = JSON.parse(v); } catch { /* ignore */ }
        }
        if (/stories[_-]?meta/i.test(k)) {
          kinds.add('story-rpg');
          const arr = Array.isArray(v) ? v : (v && Array.isArray(v.stories) ? v.stories : []);
          summary.storyCount += arr.length || 1;
          arr.forEach(item => addTitle(item && (item.title || item.name)));
        }
        if (/lorebook/i.test(k)) kinds.add('lorebook');
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          if (typeof v.generatorName === 'string' && !summary.inferredSlug) {
            summary.inferredSlug = safeSlug(v.generatorName, '');
          }
          if (Array.isArray(v.messages) && (v.title || v.name || v.characterId !== undefined)) {
            kinds.add('character-chat');
            if (!/thread/i.test(stName)) summary.threadCount += 1;
            addTitle(v.title || v.name);
          } else if (v.rolePrompt || v.initialMessages || v.avatar) {
            kinds.add('character-chat');
            if (!/character/i.test(stName)) summary.characterCount += 1;
            addTitle(v.name || v.title);
          } else if (v.title && (v.chapters || v.paragraphs || v.story || v.turns)) {
            kinds.add('story-rpg');
            summary.storyCount += 1;
            addTitle(v.title);
          }
        }
      }
    }
  }

  for (const [k, rawVal] of Object.entries(ls)) {
    if (/stories[_-]?meta|dadchat|ai-story|thread/i.test(k)) {
      kinds.add('local-state');
    }
    if (typeof rawVal === 'string' && rawVal.startsWith('{') && rawVal.length < 200000) {
      try {
        const parsed = JSON.parse(rawVal);
        if (parsed && typeof parsed.title === 'string') addTitle(parsed.title);
      } catch { /* ignore */ }
    }
  }

  summary.detectedKinds = Array.from(kinds);
  summary.sampleTitles = Array.from(titles);
  return summary;
}

export async function computeContentHash(snapshot) {
  // Hash only deterministic data (databases + localStorage), excluding capture timestamp.
  const canonical = JSON.stringify({
    origin: snapshot.origin || '',
    databases: snapshot.databases || [],
    localStorage: snapshot.localStorage || {}
  });
  return sha256Hex(canonical);
}
