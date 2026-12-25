# AGENTS.md — Perchance Chat Keeper

Shared engineering rules for AI coding agents working in `perchance-chat-keeper`.

## Purpose & Architecture
- **Manifest V3 Chrome Extension** (`manifest.json`, zero third-party runtime dependencies, strict CSP `script-src 'self'; object-src 'self'`).
- **Eviction Protection:** `src/content-agent.js` runs in all `perchance.org` and `<hash>.perchance.org` frames (`all_frames: true`), requests `navigator.storage.persist()`, maps parent generator slugs to child `<hash>.perchance.org` origins, and captures/restores all `indexedDB.databases()` + `localStorage`.
- **Passive Write Detection:** `src/page-watcher.js` (`world: "MAIN"`) wraps IndexedDB/localStorage writes passively with a 4-second debounce so active chats auto-snapshot without mutating page state.
- **Eviction-Proof Vault + Add-Only Folder Sync:** `src/vault-db.js` stores rolling snapshots inside the extension's `"unlimitedStorage"` IndexedDB, and `src/folder-sync.js` writes add-only, SHA-256 deduplicated JSON snapshots (`<slug>/snapshots/snap-YYYYMMDD-HHMMSS-<sha8>.json`) to any user-selected local or cloud-synced folder (`showDirectoryPicker`).

## House Rules
- **Dark theme by default** across `src/popup.html` and `src/vault.html` (`src/styles.css`).
- **Zero community features:** No accounts, feeds, comments, cloud servers, or telemetry. Everything stays 100% local/user-owned.
- **Chrome Web Store compliance:** Keep the Tip link strictly inside the extension's own UI (`popup.html`, `vault.html`); never inject banners, ads, or outbound links into Perchance pages.
- **Add-only disk sync & secret hygiene:** `src/folder-sync.js` must never delete existing `snap-*.json` files on disk, and API keys/tokens in generator configs stay redacted on disk by default (`redactSecretsOnDisk: true`).
- **Never commit machine-specific origin lists or secrets:** `tools/local-origins*.json` stays gitignored.
- **Verification:** Run `node --test tests/keeper.test.mjs` after every code change. Shared cross-repo log rules live in `D:\projects\obsidian-asus-vault\CURRENT_HANDOFF.md` (ASUS) and `/Volumes/MacMoneyMakerSSD/Ai_apps/AI_Memory/CURRENT_HANDOFF.md` (Mac).
