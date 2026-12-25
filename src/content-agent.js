// Isolated-world content agent injected into perchance.org and *.perchance.org frames.
// Self-contained (no top-level static imports) so it runs reliably in sandboxed child iframes.
(function () {
  'use strict';
  if (window.__pckContentAgentInstalled) return;
  window.__pckContentAgentInstalled = true;

  const TAG = '__pckType';
  const ORIGIN = window.location.origin;
  const IS_TOP_PERCHANCE = window.location.hostname === 'perchance.org';

  function bytesToBase64(u8) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < u8.length; i += chunk) {
      bin += String.fromCharCode(...u8.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function encodeValue(val, opts, stats) {
    const blobMode = (opts && opts.blobMode) || 'skip-large';
    const maxBlobBytes = Number(opts && opts.maxBlobBytes) || 512 * 1024;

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
      const ctor = (val.constructor && val.constructor.name) || 'Uint8Array';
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
      for (let i = 0; i < val.length; i++) arr[i] = await encodeValue(val[i], opts, stats);
      return arr;
    }

    if (t === 'object') {
      const out = {};
      for (const k of Object.keys(val)) {
        out[k === TAG ? '__pckEscapedTag' : k] = await encodeValue(val[k], opts, stats);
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
    Float64Array
  };

  function decodeValue(raw, state) {
    if (raw === null || raw === undefined || typeof raw !== 'object') return raw;
    if (Array.isArray(raw)) return raw.map(x => decodeValue(x, state));
    if (Object.prototype.hasOwnProperty.call(raw, TAG)) {
      switch (raw[TAG]) {
        case 'number':
          return raw.v === 'NaN' ? NaN : raw.v === 'Infinity' ? Infinity : raw.v === '-Infinity' ? -Infinity : Number(raw.v);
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
          return new Ctor(buf);
        }
        case 'blob':
        case 'file': {
          const u8 = base64ToBytes(raw.b64 || '');
          if (raw[TAG] === 'file' && raw.name && typeof File !== 'undefined') {
            return new File([u8], raw.name, { type: raw.mime || 'application/octet-stream' });
          }
          return new Blob([u8], { type: raw.mime || 'application/octet-stream' });
        }
        case 'map':
          return new Map((raw.entries || []).map(([k, v]) => [decodeValue(k, state), decodeValue(v, state)]));
        case 'set':
          return new Set((raw.values || []).map(v => decodeValue(v, state)));
        case 'omitted-blob':
        case 'omitted-buffer':
        case 'omitted-typedarray':
          state.hasOmittedBinary = true;
          return undefined;
        default:
          break;
      }
    }
    const out = {};
    for (const k of Object.keys(raw)) {
      const decoded = decodeValue(raw[k], state);
      if (decoded !== undefined) {
        out[k === '__pckEscapedTag' ? TAG : k] = decoded;
      }
    }
    return out;
  }

  function detectTopSlug() {
    if (!IS_TOP_PERCHANCE) return '';
    const seg = window.location.pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
    if (!seg || seg === 'hub' || seg === 'generators' || seg.endsWith('.html')) return '';
    return seg;
  }

  function reportEmbeddedFrames() {
    if (!IS_TOP_PERCHANCE) return;
    const slug = detectTopSlug();
    if (!slug) return;
    const title = (document.title || '').replace(/\s*[―—|-]\s*Perchance.*$/i, '').trim();
    const iframes = document.querySelectorAll('iframe[src*=".perchance.org"]');
    for (const frame of iframes) {
      try {
        const u = new URL(frame.src, window.location.href);
        if (/^[a-z0-9-]+\.perchance\.org$/i.test(u.hostname) && u.hostname !== 'perchance.org') {
          chrome.runtime.sendMessage({
            type: 'PCK_MAP_ORIGIN',
            origin: u.origin,
            generatorSlug: slug,
            generatorTitle: title
          }).catch(() => {});
        }
      } catch { /* ignore */ }
    }
  }

  async function ensurePersisted(requestLock = true) {
    let persisted = false;
    let quota = null;
    let usage = null;
    try {
      if (navigator.storage && typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
        if (!persisted && requestLock && typeof navigator.storage.persist === 'function') {
          persisted = await navigator.storage.persist();
        }
      }
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        quota = est.quota || null;
        usage = est.usage || null;
      }
    } catch { /* ignore */ }
    return { persisted, quota, usage };
  }

  function readAllRecordsFromStore(store) {
    return new Promise((resolve, reject) => {
      const records = [];
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve(records);
          return;
        }
        records.push({ key: cursor.key, value: cursor.value });
        cursor.continue();
      };
      req.onerror = () => reject(req.error || new Error('Cursor read failed'));
    });
  }

  async function dumpOneDatabase(dbInfo, opts, stats) {
    const name = dbInfo.name;
    if (!name) return null;
    return new Promise((resolve) => {
      let openReq;
      try {
        openReq = indexedDB.open(name);
      } catch {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => resolve(null), 12000);
      openReq.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      openReq.onblocked = () => {
        clearTimeout(timer);
        resolve(null);
      };
      openReq.onsuccess = async () => {
        const db = openReq.result;
        try {
          const storeNames = Array.from(db.objectStoreNames || []);
          if (storeNames.length === 0) {
            db.close();
            clearTimeout(timer);
            resolve(null);
            return;
          }
          const tx = db.transaction(storeNames, 'readonly');
          const stores = [];
          for (const stName of storeNames) {
            const st = tx.objectStore(stName);
            const indexes = Array.from(st.indexNames || []).map(ixName => {
              const ix = st.index(ixName);
              return {
                name: ix.name,
                keyPath: ix.keyPath,
                unique: ix.unique,
                multiEntry: ix.multiEntry
              };
            });
            const rawRecords = await readAllRecordsFromStore(st);
            const encodedRecords = [];
            for (const rec of rawRecords) {
              encodedRecords.push({
                key: await encodeValue(rec.key, opts, stats),
                value: await encodeValue(rec.value, opts, stats)
              });
            }
            stores.push({
              name: stName,
              keyPath: st.keyPath,
              autoIncrement: Boolean(st.autoIncrement),
              indexes,
              records: encodedRecords
            });
          }
          db.close();
          clearTimeout(timer);
          const totalRecs = stores.reduce((acc, s) => acc + s.records.length, 0);
          if (totalRecs === 0) {
            resolve(null);
            return;
          }
          resolve({ name, version: db.version || 1, stores });
        } catch {
          try { db.close(); } catch { /* ignore */ }
          clearTimeout(timer);
          resolve(null);
        }
      };
    });
  }

  async function captureFrameSnapshot(opts = {}) {
    reportEmbeddedFrames();
    const storageState = await ensurePersisted(opts.requestPersist !== false);
    const blobStats = { skippedBlobs: 0, skippedBlobBytes: 0, encodedBlobs: 0, encodedBlobBytes: 0 };

    const ls = {};
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k !== null) ls[k] = window.localStorage.getItem(k);
      }
    } catch { /* ignore */ }

    const databases = [];
    try {
      if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
        const list = await indexedDB.databases();
        for (const info of list) {
          if (!info || !info.name) continue;
          const dumped = await dumpOneDatabase(info, opts, blobStats);
          if (dumped) databases.push(dumped);
        }
      }
    } catch { /* ignore */ }

    const slug = IS_TOP_PERCHANCE ? detectTopSlug() : '';
    const title = (document.title || '').replace(/\s*[―—|-]\s*Perchance.*$/i, '').trim();

    return {
      format: 'perchance-chat-keeper-snapshot',
      version: 1,
      origin: ORIGIN,
      frameUrl: window.location.href,
      isTopFrame: window === window.top,
      generatorSlug: slug,
      generatorTitle: title,
      capturedAt: new Date().toISOString(),
      persisted: storageState.persisted,
      storageQuota: storageState.quota,
      storageUsage: storageState.usage,
      blobStats,
      localStorage: ls,
      databases
    };
  }

  async function restoreOneDatabase(dbSnap, clearExisting = false) {
    if (!dbSnap || !dbSnap.name || !Array.isArray(dbSnap.stores)) return { restoredRecords: 0, skippedOmitted: 0 };
    const probeVersion = await new Promise((resolve) => {
      try {
        const r = indexedDB.open(dbSnap.name);
        r.onsuccess = () => {
          const db = r.result;
          const existingStores = new Set(Array.from(db.objectStoreNames || []));
          const missing = dbSnap.stores.some(s => !existingStores.has(s.name));
          const v = db.version || 1;
          db.close();
          resolve({ currentVersion: v, needsUpgrade: missing });
        };
        r.onerror = () => resolve({ currentVersion: 0, needsUpgrade: true });
      } catch {
        resolve({ currentVersion: 0, needsUpgrade: true });
      }
    });

    const targetVersion = probeVersion.needsUpgrade
      ? Math.max(Number(dbSnap.version) || 1, probeVersion.currentVersion + 1)
      : Math.max(Number(dbSnap.version) || 1, probeVersion.currentVersion || 1);

    return new Promise((resolve, reject) => {
      const req = indexedDB.open(dbSnap.name, targetVersion);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const stSpec of dbSnap.stores) {
          if (!db.objectStoreNames.contains(stSpec.name)) {
            const createOpts = {};
            if (stSpec.keyPath !== null && stSpec.keyPath !== undefined) createOpts.keyPath = stSpec.keyPath;
            if (stSpec.autoIncrement) createOpts.autoIncrement = true;
            const store = db.createObjectStore(stSpec.name, createOpts);
            for (const ix of stSpec.indexes || []) {
              if (ix && ix.name && !store.indexNames.contains(ix.name)) {
                try {
                  store.createIndex(ix.name, ix.keyPath, {
                    unique: Boolean(ix.unique),
                    multiEntry: Boolean(ix.multiEntry)
                  });
                } catch { /* ignore */ }
              }
            }
          }
        }
      };
      req.onerror = () => reject(req.error || new Error(`Failed to open ${dbSnap.name} for restore`));
      req.onsuccess = () => {
        const db = req.result;
        const availableStores = dbSnap.stores.map(s => s.name).filter(n => db.objectStoreNames.contains(n));
        if (availableStores.length === 0) {
          db.close();
          resolve({ restoredRecords: 0, skippedOmitted: 0 });
          return;
        }
        const tx = db.transaction(availableStores, 'readwrite');
        let restoredRecords = 0;
        let skippedOmitted = 0;

        for (const stSpec of dbSnap.stores) {
          if (!db.objectStoreNames.contains(stSpec.name)) continue;
          const store = tx.objectStore(stSpec.name);
          if (clearExisting) store.clear();
          const usesInlineKey = store.keyPath !== null && store.keyPath !== undefined;

          for (const rec of stSpec.records || []) {
            const state = { hasOmittedBinary: false };
            const val = decodeValue(rec.value, state);
            if (val === undefined || state.hasOmittedBinary) {
              skippedOmitted += 1;
              continue;
            }
            const key = decodeValue(rec.key, { hasOmittedBinary: false });
            try {
              if (usesInlineKey) store.put(val);
              else store.put(val, key);
              restoredRecords += 1;
            } catch { /* ignore individual record mismatch */ }
          }
        }

        tx.oncomplete = () => {
          db.close();
          resolve({ restoredRecords, skippedOmitted });
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error || new Error(`Restore transaction failed on ${dbSnap.name}`));
        };
      };
    });
  }

  async function restoreFrameSnapshot(snapshot, opts = {}) {
    let lsRestored = 0;
    if (snapshot.localStorage && typeof snapshot.localStorage === 'object') {
      if (opts.clearExisting) {
        try { window.localStorage.clear(); } catch { /* ignore */ }
      }
      for (const [k, v] of Object.entries(snapshot.localStorage)) {
        if (typeof v === 'string' && v !== '[REDACTED_BY_CHAT_KEEPER]') {
          try {
            window.localStorage.setItem(k, v);
            lsRestored += 1;
          } catch { /* ignore */ }
        }
      }
    }

    let idbRecords = 0;
    let skippedOmitted = 0;
    for (const dbSnap of snapshot.databases || []) {
      const res = await restoreOneDatabase(dbSnap, Boolean(opts.clearExisting));
      idbRecords += res.restoredRecords;
      skippedOmitted += res.skippedOmitted;
    }

    await ensurePersisted(true);
    return { ok: true, origin: ORIGIN, lsRestored, idbRecords, skippedOmitted };
  }

  async function pushAutoSnapshot(reason) {
    try {
      const snap = await captureFrameSnapshot({ blobMode: 'skip-large', requestPersist: true });
      const hasData = (snap.databases && snap.databases.length > 0) || Object.keys(snap.localStorage || {}).length > 0;
      if (!hasData) return;
      chrome.runtime.sendMessage({ type: 'PCK_AUTO_SNAPSHOT', reason, snapshot: snap }).catch(() => {});
    } catch { /* ignore */ }
  }

  // Listen to MAIN-world passive write pings
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__pckSource !== 'page-watcher') return;
    if (ev.data.type === 'PCK_STORAGE_MUTATED') {
      pushAutoSnapshot(`mutated:${ev.data.kind}`);
    }
  });

  // Snapshot when user switches away from an active Perchance tab
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      pushAutoSnapshot('visibility-hidden');
    }
  });

  // Listen to direct background/popup commands
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'PCK_PING_FRAME') {
      ensurePersisted(Boolean(msg.requestPersist)).then(st => {
        sendResponse({
          ok: true,
          origin: ORIGIN,
          isTopFrame: window === window.top,
          generatorSlug: detectTopSlug(),
          persisted: st.persisted,
          usage: st.usage
        });
      });
      return true;
    }
    if (msg.type === 'PCK_BROADCAST_CAPTURE') {
      captureFrameSnapshot(msg.options || {})
        .then(snapshot => {
          chrome.runtime.sendMessage({
            type: 'PCK_FRAME_CAPTURE_PUSH',
            requestId: msg.requestId,
            snapshot
          }).catch(() => {});
        })
        .catch(() => {});
      return false;
    }
    if (msg.type === 'PCK_CAPTURE_FRAME') {
      if (msg.targetOrigin && msg.targetOrigin !== ORIGIN) return false;
      captureFrameSnapshot(msg.options || {})
        .then(snapshot => sendResponse({ ok: true, snapshot }))
        .catch(err => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
      return true;
    }
    if (msg.type === 'PCK_RESTORE_FRAME') {
      if (msg.targetOrigin && msg.targetOrigin !== ORIGIN) return false;
      restoreFrameSnapshot(msg.snapshot, msg.options || {})
        .then(res => {
          sendResponse(res);
          if (msg.reloadAfter) {
            setTimeout(() => window.location.reload(), 350);
          }
        })
        .catch(err => sendResponse({ ok: false, error: String(err && err.message ? err.message : err) }));
      return true;
    }
    return false;
  });

  // Initial setup on load
  if (IS_TOP_PERCHANCE) {
    reportEmbeddedFrames();
    const obs = new MutationObserver(() => reportEmbeddedFrames());
    if (document.documentElement) {
      obs.observe(document.documentElement, { childList: true, subtree: true });
    }
  }
  setTimeout(() => pushAutoSnapshot('initial-idle'), 2200);
})();
