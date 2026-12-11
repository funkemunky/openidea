#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PACKAGING_DIR="$ROOT_DIR/packaging/flatpak"

BINARY=""
ARCH=""
VERSION=""
OUT=""
BRANCH="stable"
REPO_DIR=""

usage() {
  cat <<'EOF'
Usage: build-bundle.sh --binary <path> --arch <x86_64|aarch64> --version <ver> --out <file.flatpak> [--branch <stable|nightly>] [--repo-dir <dir>]
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --arch) ARCH="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --out) OUT="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --repo-dir) REPO_DIR="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -z "$BINARY" ] || [ -z "$ARCH" ] || [ -z "$VERSION" ] || [ -z "$OUT" ]; then
  echo "Missing required arguments" >&2
  usage >&2
  exit 2
fi

if [ "$ARCH" != "x86_64" ] && [ "$ARCH" != "aarch64" ]; then
  echo "Unsupported Flatpak arch: $ARCH (expected x86_64 or aarch64)" >&2
  exit 2
fi

if [ ! -f "$BINARY" ]; then
  echo "Binary not found: $BINARY" >&2
  exit 2
fi

# Verify binary architecture matches target Flatpak architecture.
if command -v file >/dev/null 2>&1; then
  file_info="$(file -b "$BINARY")"
  case "$ARCH" in
    x86_64)
      if [[ "$file_info" != *"x86-64"* && "$file_info" != *"x86_64"* ]]; then
        echo "Binary architecture mismatch for x86_64: $file_info" >&2
        exit 1
      fi
      ;;
    aarch64)
      if [[ "$file_info" != *"ARM aarch64"* && "$file_info" != *"aarch64"* ]]; then
        echo "Binary architecture mismatch for aarch64: $file_info" >&2
        exit 1
      fi
      ;;
  esac
elif command -v readelf >/dev/null 2>&1; then
  machine="$(readelf -h "$BINARY" | awk -F: '/Machine:/ {print $2}')"
  case "$ARCH" in
    x86_64)
      if [[ "$machine" != *"X86-64"* ]]; then
        echo "Binary architecture mismatch for x86_64: $machine" >&2
        exit 1
      fi
      ;;
    aarch64)
      if [[ "$machine" != *"AArch64"* ]]; then
        echo "Binary architecture mismatch for aarch64: $machine" >&2
        exit 1
      fi
      ;;
  esac
fi

for tool in desktop-file-validate appstreamcli flatpak flatpak-builder; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Required tool not found on PATH: $tool" >&2
    exit 1
  fi
done

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

STAGE_DIR="$WORK_DIR/stage"
BUILD_DIR="$WORK_DIR/build"
if [ -z "$REPO_DIR" ]; then
  REPO_DIR="$WORK_DIR/repo"
fi
mkdir -p "$STAGE_DIR" "$REPO_DIR"

cp "$BINARY" "$STAGE_DIR/openidea"
chmod 755 "$STAGE_DIR/openidea"
cp "$PACKAGING_DIR/openidea-wrapper.sh" "$STAGE_DIR/openidea-wrapper.sh"
chmod 755 "$STAGE_DIR/openidea-wrapper.sh"
cp "$PACKAGING_DIR/ai.l0ng.openidea.yml" "$STAGE_DIR/ai.l0ng.openidea.yml"
cp "$PACKAGING_DIR/ai.l0ng.openidea.desktop" "$STAGE_DIR/ai.l0ng.openidea.desktop"
cp "$ROOT_DIR/src-tauri/icons/source/openidea-linux.svg" "$STAGE_DIR/ai.l0ng.openidea.svg"
cp "$ROOT_DIR/src-tauri/icons/32x32.png" "$STAGE_DIR/icon-32.png"
cp "$ROOT_DIR/src-tauri/icons/128x128.png" "$STAGE_DIR/icon-128.png"
cp "$ROOT_DIR/src-tauri/icons/128x128@2x.png" "$STAGE_DIR/icon-256.png"
cp "$ROOT_DIR/src-tauri/icons/icon.png" "$STAGE_DIR/icon-512.png"
cp "$ROOT_DIR/LICENSE" "$STAGE_DIR/LICENSE"
cp "$ROOT_DIR/NOTICE" "$STAGE_DIR/NOTICE"

RELEASE_DATE="$(date -u +%Y-%m-%d)"
RELEASE_TYPE="stable"
if [[ "$VERSION" == *-* ]]; then
  RELEASE_TYPE="development"
fi

# Stamp the release version/date/type into the staged AppStream metainfo.
awk -v ver="$VERSION" -v dt="$RELEASE_DATE" -v rtype="$RELEASE_TYPE" '
  /<releases>/ {
    print
    print "    <release version=\"" ver "\" date=\"" dt "\" type=\"" rtype "\" />"
    in_releases=1
    next
  }
  /<\/releases>/ {
    in_releases=0
    print
    next
  }
  !in_releases { print }
' "$PACKAGING_DIR/ai.l0ng.openidea.metainfo.xml" > "$STAGE_DIR/ai.l0ng.openidea.metainfo.xml"

desktop-file-validate "$STAGE_DIR/ai.l0ng.openidea.desktop"
appstreamcli validate --no-net "$STAGE_DIR/ai.l0ng.openidea.metainfo.xml"

flatpak-builder \
  --user \
  --force-clean \
  --disable-rofiles-fuse \
  --arch="$ARCH" \
  --default-branch="$BRANCH" \
  --repo="$REPO_DIR" \
  "$BUILD_DIR" \
  "$STAGE_DIR/ai.l0ng.openidea.yml"

# Audit the resulting Flatpak metadata for forbidden sandbox bypasses.
METADATA="$BUILD_DIR/metadata"
if [ ! -f "$METADATA" ]; then
  echo "Expected built metadata file not found: $METADATA" >&2
  exit 1
fi

for forbidden_re in \
  '^filesystems=([^;]*;)*(host|home)(:|;|$)' \
  '^devices=([^;]*;)*all(;|$)' \
  '^sockets=([^;]*;)*(x11|session-bus|system-bus)(;|$)'; do
  if grep -Eq "$forbidden_re" "$METADATA"; then
    echo "Forbidden sandbox bypass detected in Flatpak metadata ($forbidden_re)" >&2
    cat "$METADATA" >&2
    exit 1
  fi
done

for forbidden in \
  "org.freedesktop.Flatpak" \
  "org.freedesktop.portal." \
  "org.freedesktop.Notifications" \
  "org.freedesktop.FileManager1" \
  "org.freedesktop.secrets" \
  "org.freedesktop.systemd1"; do
  if grep -qiF "$forbidden" "$METADATA"; then
    echo "Forbidden sandbox bypass detected in Flatpak metadata: $forbidden" >&2
    cat "$METADATA" >&2
    exit 1
  fi
done

mkdir -p "$(dirname "$OUT")"
flatpak build-bundle \
  --arch="$ARCH" \
  --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  "$REPO_DIR" \
  "$OUT" \
  ai.l0ng.openidea \
  "$BRANCH"

echo "Built Flatpak bundle: $OUT"
