# OpenIDEA Flatpak

OpenIDEA ships as a sandboxed Flatpak (`ai.l0ng.openidea`) for `x86_64` and `aarch64` built on `org.gnome.Sdk//51`.

## Installing a `.flatpak` bundle

```bash
flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user ./OpenIDEA_<version>_<arch>.flatpak
flatpak run ai.l0ng.openidea
```

## Sandbox permissions and portals

OpenIDEA avoids host-escape and broad filesystem permissions (`--filesystem=host`, `--filesystem=home`, `flatpak-spawn`, direct D-Bus session services) in favor of XDG Desktop Portals:

- **File & folder dialogs:** `org.freedesktop.portal.FileChooser` (`--file-forwarding` in the desktop entry)
- **Open file / reveal in file manager:** `org.freedesktop.portal.OpenURI` (`OpenFile` / `OpenDirectory`)
- **Move to trash:** `org.freedesktop.portal.Trash`
- **Desktop notifications:** `org.freedesktop.portal.Notification`
- **Saved passwords & plugin secrets:** `org.freedesktop.portal.Secret` (AES-256-GCM vault inside `$XDG_DATA_HOME/ai.l0ng.openidea/`)
- **Automation scheduler auto-start:** `org.freedesktop.portal.Background`
- **Direct sockets:** `wayland` / `fallback-x11`, `ipc`, `dri`, `network`, `pulseaudio`, `ssh-auth`, and in-sandbox `devel` (`ptrace` for debuggers)

### Optional workspace directory access

If you prefer opening an entire project tree without per-folder portal grants, grant only your projects directory:

```bash
flatpak override --user --filesystem=~/Projects ai.l0ng.openidea
```

You can also adjust overrides graphically in Flatseal.

### Optional SDK toolchains

The `org.gnome.Sdk//51` runtime includes `git`, `ssh`, `bash`, `python3`, `gcc`, `gdb`, `make`, and `cmake`. Additional sandboxed toolchains can be installed as Freedesktop SDK extensions (matching the `26.08` base):

```bash
flatpak install --user flathub \
  org.freedesktop.Sdk.Extension.rust-stable//26.08 \
  org.freedesktop.Sdk.Extension.node22//26.08 \
  org.freedesktop.Sdk.Extension.openjdk21//26.08
```

`openidea-wrapper` automatically enables installed extensions under `/usr/lib/sdk/` (or respects `FLATPAK_ENABLE_SDK_EXT`).

## Building a bundle locally

1. Build the Linux release binary (`pnpm exec tauri build --no-bundle`).
2. Install `flatpak`, `flatpak-builder`, `appstream`, `desktop-file-utils`, and `org.gnome.Sdk//51`.
3. Run:

```bash
packaging/flatpak/build-bundle.sh \
  --binary target/release/openidea \
  --arch "$(uname -m)" \
  --version 0.1.59 \
  --out OpenIDEA_0.1.59_"$(uname -m)".flatpak
```
