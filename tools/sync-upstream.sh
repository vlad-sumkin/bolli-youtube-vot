#!/usr/bin/env bash
# Sync upstream aktiwers/bolli-youtube into bolli-youtube-vot and verify VOT hooks + IPK.
set -euo pipefail

UPSTREAM_URL="https://github.com/aktiwers/bolli-youtube.git"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

FORCE_VERSION=""
TARGET_REF="upstream/main"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --version)
            FORCE_VERSION="${2:-}"
            shift 2
            ;;
        --ref)
            TARGET_REF="${2:-}"
            shift 2
            ;;
        -h|--help)
            echo "Usage: ./tools/sync-upstream.sh [--ref GIT_REF] [--version X.Y.Z]"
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

INCOMING="$(git log "HEAD..${TARGET_REF}" --oneline)"
if [[ -z "$INCOMING" ]]; then
    echo "Already up to date with ${TARGET_REF}."
    exit 0
fi

PREV_VER="$(python3 -c 'import json; print(json.load(open("apps/bolli-youtube/appinfo.json"))["version"])')"
UPSTREAM_VER="$(git show "${TARGET_REF}:apps/bolli-youtube/appinfo.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')"
PREV_PKG_HASH="$(sha256sum package.json | awk '{print $1}')"

echo "=== Current fork version : $PREV_VER ==="
echo "=== Upstream ref         : $TARGET_REF ($UPSTREAM_VER) ==="
echo "=== Incoming commits ==="
echo "$INCOMING"

set +e
git merge --no-commit --no-ff "${TARGET_REF}"
MERGE_RC=$?
set -e

MERGE_HEAD_FILE="$(git rev-parse --git-path MERGE_HEAD)"
EXPECTED_COMMIT="$(git rev-parse "${TARGET_REF}^{commit}")"
if [[ ! -f "$MERGE_HEAD_FILE" ]]; then
    echo "Error: git merge did not create MERGE_HEAD (exit ${MERGE_RC}); aborting." >&2
    exit 1
fi
ACTUAL_MERGE_HEAD="$(tr -d '[:space:]' < "$MERGE_HEAD_FILE")"
if [[ "$ACTUAL_MERGE_HEAD" != "$EXPECTED_COMMIT" ]]; then
    echo "Error: MERGE_HEAD (${ACTUAL_MERGE_HEAD}) does not match ${TARGET_REF} (${EXPECTED_COMMIT}); aborting." >&2
    exit 1
fi

if [[ $MERGE_RC -ne 0 ]]; then
    while IFS= read -r conflict_file; do
        [[ -z "$conflict_file" ]] && continue
        case "$conflict_file" in
            README.md)
                echo "Auto-resolving metadata conflict: keeping fork README.md"
                git checkout --ours -- README.md
                git add README.md
                ;;
            apps/bolli-youtube/appinfo.json)
                echo "Auto-resolving metadata conflict: taking upstream appinfo.json base"
                git checkout --theirs -- apps/bolli-youtube/appinfo.json
                git add apps/bolli-youtube/appinfo.json
                ;;
        esac
    done < <(git diff --name-only --diff-filter=U)

    REMAINING_CONFLICTS="$(git diff --name-only --diff-filter=U)"
    if [[ -n "$REMAINING_CONFLICTS" ]]; then
        echo "" >&2
        echo "Merge paused due to code conflicts in:" >&2
        echo "$REMAINING_CONFLICTS" >&2
        echo "" >&2
        echo "Resolve conflicts keeping VOT hooks (see docs/VOT-UPSTREAM-SYNC.md)," >&2
        echo "keep YouTube icon + upstream version in apps/bolli-youtube/appinfo.json," >&2
        echo "then run: npm run build && node tools/test-vot.mjs && python3 tools/package-ipk.py" >&2
        exit 2
    fi
fi

TARGET_VER="$(python3 - "$UPSTREAM_VER" "$FORCE_VERSION" <<'PY'
import sys

def parse(v):
    parts = [int(x) for x in v.strip().split(".")]
    if len(parts) != 3:
        raise ValueError(f"Expected X.Y.Z version, got: {v}")
    return tuple(parts)

up_v, forced = sys.argv[1], sys.argv[2]
chosen = forced if forced else up_v
parse(chosen)
print(chosen)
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
data["handlesRelaunch"] = True
open(path, "w", encoding="utf-8").write(json.dumps(data, indent=4) + "\n")
PY
git add apps/bolli-youtube/appinfo.json

NEW_PKG_HASH="$(sha256sum package.json | awk '{print $1}')"
if [[ ! -d node_modules || "$NEW_PKG_HASH" != "$PREV_PKG_HASH" ]]; then
    echo "Installing npm dependencies..."
    npm install
fi

npm run build
node tools/test-vot.mjs
python3 tools/package-ipk.py

echo ""
echo "Sync verified! Next steps:"
echo "  git status"
echo "  git commit -m \"chore: sync upstream Bolli YouTube $TARGET_VER\""
echo "  git tag -a v$TARGET_VER-vot -m \"Bolli YouTube VOT $TARGET_VER\""
echo "  git push origin main v$TARGET_VER-vot"
