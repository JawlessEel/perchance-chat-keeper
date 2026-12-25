#!/usr/bin/env python3
"""Scan a local Chrome profile's IndexedDB folder for runtime <hash>.perchance.org origins.

Excludes perchance.org root code-editor drafts and utility/ad helper subdomains by default,
and outputs a clean JSON list (not committed to git) that can be loaded directly into
Perchance Chat Keeper's Bulk Origin Rescue panel in vault.html.
"""
from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path

FOLDER_RE = re.compile(r"^https_([a-z0-9.-]*perchance\.org)_0\.indexeddb\.(leveldb|blob)$", re.IGNORECASE)

UTILITY_HOSTS = {
    "upload.perchance.org",
    "user-uploads.perchance.org",
    "comments-plugin.perchance.org",
    "image-generation.perchance.org",
    "text-generation.perchance.org",
    "ai-agent-worker.perchance.org",
    "ads.perchance.org",
    "ad-sandbox.perchance.org",
}


def default_idb_dir() -> Path:
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        return Path(local_app_data) / "Google" / "Chrome" / "User Data" / "Default" / "IndexedDB"
    return Path.home() / "Library" / "Application Support" / "Google" / "Chrome" / "Default" / "IndexedDB"


def dir_bytes(path: Path) -> int:
    total = 0
    for root, _, files in os.walk(path):
        for fn in files:
            try:
                total += os.path.getsize(os.path.join(root, fn))
            except OSError:
                pass
    return total


def scan_origins(idb_dir: Path, min_bytes: int = 4096, include_editor_root: bool = False) -> list[dict]:
    by_host: dict[str, dict] = {}
    if not idb_dir.is_dir():
        raise FileNotFoundError(f"IndexedDB directory not found: {idb_dir}")

    for entry in os.listdir(idb_dir):
        m = FOLDER_RE.match(entry)
        if not m:
            continue
        host = m.group(1).lower()
        if host in UTILITY_HOSTS:
            continue
        if not include_editor_root and host in ("perchance.org", "www.perchance.org"):
            continue
        kind = m.group(2).lower()
        sz = dir_bytes(idb_dir / entry)
        rec = by_host.setdefault(
            host,
            {"origin": f"https://{host}", "leveldbBytes": 0, "blobBytes": 0, "totalBytes": 0},
        )
        if kind == "leveldb":
            rec["leveldbBytes"] += sz
        else:
            rec["blobBytes"] += sz
        rec["totalBytes"] = rec["leveldbBytes"] + rec["blobBytes"]

    filtered = [v for v in by_host.values() if v["totalBytes"] >= min_bytes]
    filtered.sort(key=lambda r: r["totalBytes"], reverse=True)
    return filtered


def main() -> None:
    ap = argparse.ArgumentParser(description="Export local Chrome Perchance IndexedDB origins for Bulk Rescue.")
    ap.add_argument("--idb-dir", type=Path, default=default_idb_dir(), help="Chrome profile IndexedDB path")
    ap.add_argument("--min-bytes", type=int, default=4096, help="Skip empty origin shells smaller than N bytes")
    ap.add_argument(
        "--include-editor-root",
        action="store_true",
        help="Include https://perchance.org root editor drafts (excluded by default)",
    )
    ap.add_argument(
        "--out",
        type=Path,
        default=Path(__file__).resolve().parent / "local-origins.json",
        help="Output JSON path (gitignored)",
    )
    args = ap.parse_args()

    origins = scan_origins(args.idb_dir, min_bytes=args.min_bytes, include_editor_root=args.include_editor_root)
    payload = {
        "sourceDir": str(args.idb_dir),
        "minBytes": args.min_bytes,
        "count": len(origins),
        "totalMB": round(sum(o["totalBytes"] for o in origins) / (1024 * 1024), 2),
        "origins": origins,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"Found {payload['count']} runtime Perchance origin(s) ({payload['totalMB']} MB) -> {args.out}")


if __name__ == "__main__":
    main()
