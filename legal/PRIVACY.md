# Privacy Policy — Perchance Chat Keeper

**Effective Date:** December 24, 2026

## Single Purpose
Perchance Chat Keeper protects user-created chats, stories, characters, and generator state on `perchance.org` and `*.perchance.org` from accidental browser storage eviction by locking local site storage (`navigator.storage.persist()`), maintaining an eviction-proof local extension vault, and optionally syncing add-only JSON backup snapshots to a local folder selected by the user.

## Data Collection & Transmission
- **100% Local & User-Owned:** Perchance Chat Keeper does **not** operate any backend servers, analytics, telemetry, crash trackers, or remote APIs.
- **No External Transmission:** No chat messages, stories, character prompts, generator configurations, browsing history, or personal identifiers are ever transmitted to the developer or any third party.
- **Local Folder Sync (Optional):** If you choose a folder on your device using your browser's native File System Access picker (`showDirectoryPicker`), backup `.json` files are written strictly to that folder. If you choose a folder managed by your own cloud sync client (such as Google Drive, Dropbox, OneDrive, or iCloud Drive), those files remain exclusively in your own account under that provider's terms.
- **Automatic Secret Redaction:** By default, API key or token fields inside generator settings are redacted (`[REDACTED_BY_CHAT_KEEPER]`) when writing JSON backups to disk.

## Permissions Used
- `storage` & `unlimitedStorage`: Stores extension preferences and prevents Chrome from auto-evicting your local extension backup vault.
- `alarms`: Runs periodic background auto-backups of open Perchance tabs at your chosen interval.
- `tabs`: Detects open `perchance.org` tabs for manual/scheduled capture and restores snapshots into matching `*.perchance.org` origins.
- `downloads`: Exports manual `.json` backups when you click Download/Export.
- Host permissions (`https://perchance.org/*`, `https://*.perchance.org/*`): Reads and restores IndexedDB and `localStorage` inside Perchance's sandboxed generator iframes.

## Optional Support / Tip Link
The extension popup and Vault Studio header include an optional outbound link (e.g., Ko-fi / Buy Me a Coffee) that opens only if clicked by the user. Clicking it sends no extension or chat data.
