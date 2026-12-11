#!/usr/bin/env bash
set -e

enable_sdk_ext() {
  local ext="$1"
  local dir="/usr/lib/sdk/$ext"
  [ -d "$dir" ] || return 0
  if [ -r "$dir/enable.sh" ]; then
    # shellcheck source=/dev/null
    . "$dir/enable.sh"
  elif [ -d "$dir/bin" ]; then
    case ":${PATH:-}:" in
      *":$dir/bin:"*) ;;
      *) export PATH="$dir/bin${PATH:+:$PATH}" ;;
    esac
  fi
}

if [ "${FLATPAK_ENABLE_SDK_EXT+set}" = "set" ]; then
  if [ "$FLATPAK_ENABLE_SDK_EXT" = "*" ]; then
    for dir in /usr/lib/sdk/*; do
      [ -d "$dir" ] && enable_sdk_ext "$(basename "$dir")"
    done
  elif [ "$FLATPAK_ENABLE_SDK_EXT" != "none" ] && [ -n "$FLATPAK_ENABLE_SDK_EXT" ]; then
    IFS=',' read -ra _exts <<< "$FLATPAK_ENABLE_SDK_EXT"
    for ext in "${_exts[@]}"; do
      [ -n "$ext" ] && enable_sdk_ext "$ext"
    done
  fi
else
  for dir in /usr/lib/sdk/*; do
    [ -d "$dir" ] && enable_sdk_ext "$(basename "$dir")"
  done
fi

exec /app/bin/openidea "$@"
