# Chrome Web Store Listing & Submission Guide — Perchance Chat Keeper

- **Extension Name:** `Perchance Chat Keeper`
- **Manifest Version:** `3`
- **Version:** `1.1.1`
- **Visibility:** Public
- **Category:** Productivity > Tools (or Workflow & Planning)
- **Language:** English (United States)
- **Homepage URL:** `https://github.com/JawlessEel/perchance-chat-keeper` (or update if repo stays private)
- **Privacy Policy URL:** `https://jawlesseel.github.io/app-legal/perchance-chat-keeper/privacy.html`
- **Support Contact Email:** `ajsummitridge@gmail.com`

## Short Description (123 chars — ≤ 132 limit)
```text
Locks Perchance storage against silent eviction, backs up chats and stories locally, and exports/restores JSON in one click.
```

## Single Purpose Statement
```text
Protects user-created chats, stories, characters, and generator state on perchance.org and *.perchance.org from browser storage eviction by locking local site storage, saving snapshots to an eviction-proof local extension vault, and offering optional add-only local folder JSON backup and restore.
```

## Detailed Description
```text
Perchance Chat Keeper protects your Perchance chats, stories, characters, and RPG worlds from accidental browser storage eviction.

Because Perchance runs each generator inside a sandboxed *.perchance.org iframe, IndexedDB and localStorage default to Chrome's best-effort storage and can be silently cleared under disk pressure. Perchance Chat Keeper runs locally in your browser with zero developer servers, zero analytics, and zero page or ad injection.

Key Features
- Chrome Storage Eviction Lock: Automatically calls navigator.storage.persist() inside Perchance runtime frames so Chrome avoids silently evicting your generator data.
- Eviction-Proof Local Vault: Saves deduplicated snapshots inside an extension vault backed by unlimitedStorage.
- Smart Runtime Filter: Targets <hash>.perchance.org chat and story databases while skipping the perchance.org root code editor drafts and helper widget subdomains (upload, comments, ad sandboxes).
- Deep Chat & RPG Story Extraction: Recognizes DadChat (chatApp-db-kv-plugin active threads, saveslot:* archives, characterBook, worldBook, lorebooks) and RPG story databases (stories-db-kv-plugin, storiesMeta-db-kv-plugin). Export clean generator-code-free Chat JSON (dad-full) in one click.
- Add-Only Disk & Cloud Folder Sync: Pick any local folder (including a folder synced by Google Drive, Dropbox, OneDrive, or iCloud Drive) using Chrome's File System Access picker to save timestamped JSON snapshots and chats-latest.json with API-key redaction enabled by default.
- Native Import & Merge-to-Tab Restore: Import Chat Keeper or dad-full JSON backups and merge stories and characters straight into an open Perchance tab without overwriting existing threads.
- Bulk Origin Rescue: Sweep existing *.perchance.org origins natively through Chrome's indexedDB.databases() API.

Privacy
All processing stays on your device. No chats, stories, characters, prompts, or browsing history are sent to any developer server. Optional folder sync writes strictly to the folder you pick. An optional outbound Tip Jar link in the popup/Vault header opens only if you click it.
```

## Permission Justifications (copy into CWS Developer Dashboard)

- **`storage`:** Stores extension settings (auto-backup interval, blob size limit, redaction toggle, and optional Tip Jar link) locally in `chrome.storage.local`.
- **`unlimitedStorage`:** Prevents Chrome from automatically evicting the extension's local backup vault (`IndexedDB`) when disk space runs low, which is required for reliable chat and story backups.
- **`alarms`:** Schedules periodic background auto-backups of open `perchance.org` tabs at the user's configured interval without keeping the service worker persistently running.
- **`tabs`:** Detects open `perchance.org` tabs for manual and scheduled backups, maps the top-level generator slug/title to its sandboxed `*.perchance.org` child iframe, and restores snapshots into matching origins.
- **`downloads`:** Saves manual `.json` backup exports when the user clicks Download/Export in the popup or Vault Studio.
- **Host permissions (`https://perchance.org/*`, `https://*.perchance.org/*`):** Required to run content scripts inside Perchance's sandboxed generator iframes (`all_frames: true`) to request `navigator.storage.persist()`, detect storage writes passively, read IndexedDB/`localStorage` for backups, and restore snapshots on user action. No other websites are accessed.

## Remote Code Declaration
- **Are you using remote code?** **No.** All JavaScript, HTML, and CSS are bundled inside the extension ZIP. No external scripts, CDNs, `eval()`, or `new Function()` calls are used.

## Privacy Practices / Data Usage Disclosures
- **Data collection:** **No** user data is collected, sold, or transmitted to the developer or third parties.
- **Single-purpose compliance:** Confirmed (Perchance storage lock, local backup vault, optional user-chosen folder sync, and JSON export/restore).
- **External requests:** None made automatically. Only user-clicked outbound link (`Tip Jar` -> `https://ko-fi.com/jawless`).
- **Certify disclosures:** Check all 3 standard CWS certifications (no selling/transferring data, no unrelated use, no creditworthiness/lending).

## Required Graphics (before clicking Submit)
- **Store Icon:** `icons/icon-128.png` (128×128 PNG — included in package)
- **Screenshots (at least 1 required):** 1280×800 or 640×400 PNG/JPEG showing:
  1. Popup on an open Perchance tab (Storage Locked + Backup Tab Now)
  2. Vault & Folder Sync Studio (saved origins, Chat JSON export, Merge to Open Tab)
- **Small Promo Tile (recommended):** 440×280 PNG/JPEG

## Version History
- **1.1.1 (2026-12-25):** Shortened manifest description to 123 chars for Chrome Web Store compliance; added clean CWS packager script and submission guide; bumped `package.json` version to match manifest.
- **1.1.0 (2026-12-24):** Added editor-root and utility subdomain filtering, DadChat `saveslot:*` & RPG extraction, native `dad-full` JSON import/export, Merge to Open Tab, and Bulk Origin Rescue retries.
- **1.0.0 (2026-12-24):** Initial Manifest V3 release.
