# Perchance Chat Keeper

A dark-themed, zero-backend **Manifest V3 Chrome Extension** that stops Chrome from silently wiping Perchance chats, DadChat (`Dad-CORE v2.0`) stories and save slots, characters, and RPG worlds.

## What It Does
1. **Chrome Storage Eviction Lock (`navigator.storage.persist()`):** Reaches inside Perchance's sandboxed `<hash>.perchance.org` generator iframes (`all_frames: true`) and requests persistent storage so Chrome stops auto-evicting generator data under disk pressure.
2. **Runtime Chat Filter (Skips 50+ MB Generator Source Code):** Automatically targets `<hash>.perchance.org` runtime chat/story databases while skipping `perchance.org` root code-editor drafts (`perchance-local-backups-v2` / `weldCompanionFolder`) and helper widgets (`upload.perchance.org`, `comments-plugin.perchance.org`, ad sandboxes).
3. **Deep DadChat & RPG Story Extraction (`Chat JSON` / `type: "dad-full"`):** Recognizes DadChat `chatApp-db-kv-plugin` active `threads`, **`saveslot:*`** archives, `characterBook`, `worldBook`, and `lorebooks`, plus Perchance RPG `stories-db-kv-plugin` / `storiesMeta-db-kv-plugin`. Clicking **`Chat JSON`** downloads a clean, generator-code-free `type: "dad-full"` backup merging both active and save-slot stories.
4. **Native DadChat Backup Import & Merge-to-Tab Restore:** **Import Backup (.json)** natively accepts DadChat `DCranker-full-backup-*.json` (`type: "dad-full"`) exports, and **Merge to Open Tab** merges imported or rescued stories and characters straight into any open Perchance generator tab without wiping existing threads.
5. **Add-Only Disk & Cloud Folder Sync:** Pick any folder on your computer—including a folder inside **Google Drive, Dropbox, OneDrive, or iCloud Drive**—and Chat Keeper writes permanent, add-only timestamped `.json` snapshots plus clean **`chats-latest.json`** story exports with automatic API-key/token redaction.
6. **Built-in Tip Jar Link:** Ships wired to `https://ko-fi.com/jawless` (`♥ Tip Jar`) in the popup and Vault Studio header (customizable in Settings, zero injection onto Perchance pages, Chrome Web Store compliant).

## Install in Chrome (Unpacked / Developer Mode)
1. Download `perchance-chat-keeper-v1.1.1.zip` from the [Releases](https://github.com/JawlessEel/perchance-chat-keeper/releases) page and unzip it (or clone this repo).
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder (the folder containing `manifest.json`). When updating later, replace the files or `git pull` and click the **Reload (`⟳`)** icon on **Perchance Chat Keeper**.
4. Click the **Perchance Chat Keeper** shield icon -> **Open Vault & Folder Sync** -> **Choose Sync Folder...** to connect your local or cloud-synced backup folder.

## Rescuing Existing Chrome Perchance Storage
To generate a list of all non-empty runtime `<hash>.perchance.org` IndexedDB origins currently stored in your Chrome `Default` profile (excluding editor root and utility subdomains):

```powershell
python tools\list-chrome-perchance-origins.py
```

Then open **Vault & Sync Studio** -> **Bulk Origin Rescue** -> **Load Origin List (.json/.txt)** -> select `tools\local-origins.json` -> **Start Bulk Rescue**.

## Run Tests
```powershell
node --test tests/keeper.test.mjs
```
