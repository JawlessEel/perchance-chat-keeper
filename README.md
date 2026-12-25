# Perchance Chat Keeper

A dark-themed, zero-backend **Manifest V3 Chrome Extension** that stops Chrome from silently wiping Perchance chats, stories, characters, and RPG worlds.

## What It Does
1. **Chrome Storage Eviction Lock (`navigator.storage.persist()`):** Reaches inside Perchance's sandboxed `<hash>.perchance.org` iframes (`all_frames: true`) and requests persistent storage so Chrome stops auto-evicting generator data under disk pressure.
2. **Eviction-Proof Extension Vault (`unlimitedStorage`):** Automatically snapshots active Perchance `IndexedDB` databases and `localStorage` on writes, tab switches, and a background timer into the extension's own `unlimitedStorage` vault (rolling version history with SHA-256 deduplication).
3. **Add-Only Disk & Cloud Folder Sync:** Pick any folder on your computer—including a folder inside **Google Drive, Dropbox, OneDrive, or iCloud Drive**—and Chat Keeper writes permanent, add-only timestamped `.json` snapshots (`<generator>/snapshots/snap-YYYYMMDD-HHMMSS-<sha8>.json`) with automatic API-key redaction.
4. **1-Click Restore & Bulk Origin Rescue:** Restore any snapshot straight back into its `<hash>.perchance.org` IndexedDB + `localStorage` in one click, or use **Bulk Origin Rescue** in Vault Studio to sweep and rescue dozens/hundreds of existing `<hash>.perchance.org` origins already sitting in your Chrome profile.
5. **Built-in Tip Jar Link:** Ships wired to `https://ko-fi.com/jawless` (`♥ Tip Jar`) in the popup and Vault Studio header (customizable in Settings, zero injection onto Perchance pages, Chrome Web Store compliant).

## Load Unpacked in Chrome
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select this repository folder (`D:\projects\perchance-chat-keeper`).
3. Click the **Perchance Chat Keeper** shield icon -> **Open Vault & Folder Sync** -> **Choose Sync Folder...** to connect your local or cloud-synced backup folder.

## Rescuing Existing Chrome Perchance Storage
To generate a list of all non-empty `*.perchance.org` IndexedDB origins currently stored in your Chrome `Default` profile:

```powershell
python tools\list-chrome-perchance-origins.py
```

Then open **Vault & Sync Studio** -> **Bulk Origin Rescue** -> **Load Origin List (.json/.txt)** -> select `tools\local-origins.json` -> **Start Bulk Rescue**.

## Run Tests
```powershell
node --test tests/keeper.test.mjs
```
