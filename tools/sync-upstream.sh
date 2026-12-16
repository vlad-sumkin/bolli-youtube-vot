#!/usr/bin/env bash
# Sync upstream aktiwers/bolli-youtube into bolli-youtube-vot and verify VOT hooks + IPK.
set -euo pipefail

UPSTREAM_URL="https://github.com/aktiwers/bolli-youtube.git"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

FORCE_VERSION=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --version)
            FORCE_VERSION="${2:-}"
            shift 2
            ;;
        -h|--help)
            echo "Usage: ./tools/sync-upstream.sh [--version X.Y.Z]"
            exit 0
            ;;
        *)
            echo "Unknown argument: $1" >&2
            exit 1
            ;;
    esac
done

if [[ -n "$(git status --porcelain)" ]]; then
    echo "Error: working tree is not clean. Commit or stash changes first." >&2
    git status -s >&2
    exit 1
fi

if ! git remote get-url upstream >/dev/null 2>&1; then
    echo "Adding upstream remote: $UPSTREAM_URL"
    git remote add upstream "$UPSTREAM_URL"
fi

echo "Fetching upstream..."
git fetch upstream --tags

INCOMING="$(git log HEAD..upstream/main --oneline)"
if [[ -z "$INCOMING" ]]; then
    echo "Already up to date with upstream/main."
    exit 0
fi

PREV_VER="$(python3 -c 'import json; print(json.load(open("apps/bolli-youtube/appinfo.json"))["version"])')"
UPSTREAM_VER="$(git show upstream/main:apps/bolli-youtube/appinfo.json | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')"
PREV_PKG_HASH="$(sha256sum package.json | awk '{print $1}')"

echo "=== Current fork version : $PREV_VER ==="
echo "=== Upstream version     : $UPSTREAM_VER ==="
echo "=== Incoming commits ==="
echo "$INCOMING"

set +e
git merge --no-commit --no-ff upstream/main
MERGE_RC=$?
set -e

if [[ $MERGE_RC -ne 0 ]]; then
    echo "" >&2
    echo "Merge paused due to conflicts in:" >&2
    git diff --name-only --diff-filter=U >&2
    echo "" >&2
    echo "Resolve conflicts keeping VOT hooks (see docs/VOT-UPSTREAM-SYNC.md)," >&2
    echo "keep YouTube icon + monotonic version in apps/bolli-youtube/appinfo.json," >&2
    echo "then run: npm run build && node tools/test-vot.mjs && python3 tools/package-ipk.py" >&2
    exit 2
fi

TARGET_VER="$(python3 - "$PREV_VER" "$UPSTREAM_VER" "$FORCE_VERSION" <<'PY'
import sys

def parse(v):
    parts = [int(x) for x in v.strip().split(".")]
    if len(parts) != 3:
        raise ValueError(f"Expected X.Y.Z version, got: {v}")
    return tuple(parts)

prev_v, up_v, forced = sys.argv[1], sys.argv[2], sys.argv[3]
if forced:
    parse(forced)
    print(forced)
else:
    p = parse(prev_v)
    next_p = (p[0], p[1], p[2] + 1)
    u = parse(up_v)
    win = max(next_p, u)
    print(f"{win[0]}.{win[1]}.{win[2]}")
PY
)"

python3 - "$TARGET_VER" <<'PY'
import json, sys
path = "apps/bolli-youtube/appinfo.json"
data = json.load(open(path, encoding="utf-8"))
data["version"] = sys.argv[1]
data["icon"] = "icon-yt-80.png"
data["mediumLargeIcon"] = "icon-yt-115.png"
data["largeIcon"] = "icon-yt-130.png"
data["extraLargeIcon"] = "icon-yt-192.png"
data["iconColor"] = "#ffffff"
open(path, "w", encoding="utf-8").write(json.dumps(data, indent=4) + "\n")
PY

NEW_PKG_HASH="$(sha256sum package.json | awk '{print $1}')"
if [[ "$NEW_PKG_HASH" != "$PREV_PKG_HASH" ]]; then
    echo "package.json changed; running npm install..."
    npm install
fi

npm run build
node tools/test-vot.mjs
python3 tools/package-ipk.py

echo ""
echo "Sync verified! Next steps:"
echo "  git status"
echo "  git commit -m \"chore: sync upstream Bolli YouTube $UPSTREAM_VER (fork $TARGET_VER)\""
echo "  git tag -a v$TARGET_VER -m \"Bolli YouTube VOT $TARGET_VER (upstream $UPSTREAM_VER)\""
echo "  git push origin main --tags"
