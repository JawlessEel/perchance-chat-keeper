// Passive MAIN-world storage write notifier for Perchance frames.
// Calls original IndexedDB / localStorage methods untouched and emits a debounced
// window message so the isolated-world content agent can snapshot active chats.
(function () {
  'use strict';
  if (window.__pckWatcherInstalled) return;
  window.__pckWatcherInstalled = true;

  let timer = null;
  function notifyWrite(kind) {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        window.postMessage({ __pckSource: 'page-watcher', type: 'PCK_STORAGE_MUTATED', kind }, '*');
      } catch { /* ignore */ }
    }, 4000);
  }

  try {
    if (typeof IDBObjectStore !== 'undefined' && IDBObjectStore.prototype) {
      for (const method of ['put', 'add', 'delete', 'clear']) {
        const orig = IDBObjectStore.prototype[method];
        if (typeof orig === 'function') {
          IDBObjectStore.prototype[method] = function (...args) {
            const res = orig.apply(this, args);
            notifyWrite('idb');
            return res;
          };
        }
      }
    }
  } catch { /* ignore */ }

  try {
    if (typeof Storage !== 'undefined' && Storage.prototype) {
      for (const method of ['setItem', 'removeItem', 'clear']) {
        const orig = Storage.prototype[method];
        if (typeof orig === 'function') {
          Storage.prototype[method] = function (...args) {
            const res = orig.apply(this, args);
            if (this === window.localStorage) notifyWrite('localStorage');
            return res;
          };
        }
      }
    }
  } catch { /* ignore */ }
})();
