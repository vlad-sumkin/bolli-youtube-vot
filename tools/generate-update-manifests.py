#!/usr/bin/env python3
"""Generate v1/check and Homebrew-compatible apps.json update manifests."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

VERSION_RE = re.compile(r"^\d+\.\d+\.\d+$")
APP_ID = "org.bolli.youtube"
APP_TITLE = "Bolli YouTube VOT"
APP_DESC = (
    "Fast YouTube client for LG webOS TVs with Yandex Voice-Over Translation (VOT), "
    "Yandex OAuth live voices, ad block, and SponsorBlock."
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate v1/check and apps.json update manifests.")
    parser.add_argument("--version", required=True, help="App version X.Y.Z")
    parser.add_argument("--ipk", required=True, type=Path, help="Path to built IPK file")
    parser.add_argument("--out-dir", required=True, type=Path, help="Output directory for manifests")
    parser.add_argument("--repo", default="vlad-sumkin/bolli-youtube-vot", help="GitHub owner/repo")
    parser.add_argument("--tag", default="", help="Release tag (default: v<version>-vot)")
    args = parser.parse_args()

    if not VERSION_RE.match(args.version):
        raise ValueError(f"Expected X.Y.Z version, got: {args.version}")
    if not args.ipk.is_file():
        raise FileNotFoundError(f"Missing IPK file: {args.ipk}")

    tag = args.tag or f"v{args.version}-vot"
    ipk_size = args.ipk.stat().st_size
    ipk_sha256 = sha256_file(args.ipk)
    icon_uri = f"https://raw.githubusercontent.com/{args.repo}/main/apps/bolli-youtube/icon-yt-130.png"
    source_url = f"https://github.com/{args.repo}"
    ipk_url = f"https://github.com/{args.repo}/releases/download/{tag}/{args.ipk.name}"

    v1_dir = args.out_dir / "v1"
    v1_dir.mkdir(parents=True, exist_ok=True)
    (v1_dir / "check").write_text(json.dumps({"latest": args.version}) + "\n", encoding="utf-8")

    apps_index = {
        "paging": {
            "page": 1,
            "count": 1,
            "maxPage": 1,
            "itemsTotal": 1,
            "prevUrl": None,
            "nextUrl": None,
        },
        "packages": [
            {
                "id": APP_ID,
                "title": APP_TITLE,
                "iconUri": icon_uri,
                "shortDescription": APP_DESC,
                "pool": "main",
                "manifest": {
                    "id": APP_ID,
                    "title": APP_TITLE,
                    "version": args.version,
                    "type": "web",
                    "appDescription": APP_DESC,
                    "iconUri": icon_uri,
                    "sourceUrl": source_url,
                    "rootRequired": False,
                    "ipkUrl": ipk_url,
                    "ipkSize": ipk_size,
                    "ipkHash": {"sha256": ipk_sha256},
                },
            }
        ],
    }
    (args.out_dir / "apps.json").write_text(json.dumps(apps_index, indent=2) + "\n", encoding="utf-8")
    print(f"Generated update manifests in {args.out_dir} (version={args.version}, sha256={ipk_sha256})")


if __name__ == "__main__":
    main()
