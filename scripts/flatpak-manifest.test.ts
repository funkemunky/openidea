// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const rootDir = resolve(import.meta.dirname, "..");
const read = (relPath: string) => readFileSync(resolve(rootDir, relPath), "utf8");

describe("Flatpak packaging", () => {
  const tauriConf = JSON.parse(read("src-tauri/tauri.conf.json")) as {
    identifier: string;
    productName: string;
    bundle?: { license?: string };
  };

  it("matches app identity and keeps sandbox permissions portal-scoped in the Flatpak manifest", () => {
    const manifest = parseYaml(read("packaging/flatpak/ai.l0ng.openidea.yml")) as {
      id: string;
      runtime: string;
      "runtime-version": string;
      sdk: string;
      command: string;
      "finish-args": string[];
    };

    expect(manifest.id).toBe(tauriConf.identifier);
    expect(manifest.runtime).toBe("org.gnome.Sdk");
    expect(manifest["runtime-version"]).toBe("51");
    expect(manifest.sdk).toBe("org.gnome.Sdk");
    expect(manifest.command).toBe("openidea-wrapper");

    const finishArgs = manifest["finish-args"];
    for (const required of [
      "--socket=wayland",
      "--socket=fallback-x11",
      "--share=ipc",
      "--device=dri",
      "--share=network",
      "--socket=pulseaudio",
      "--socket=ssh-auth",
      "--allow=devel",
      "--env=GTK_USE_PORTAL=1",
    ]) {
      expect(finishArgs).toContain(required);
    }

    const forbiddenPatterns = [
      /^--filesystem=(host|home)(:|\/|$)/,
      /^--device=all$/,
      /^--socket=(x11|session-bus|system-bus)$/,
      /org\.freedesktop\.Flatpak/,
      /org\.freedesktop\.portal\./,
      /org\.freedesktop\.Notifications/,
      /org\.freedesktop\.FileManager1/,
      /org\.freedesktop\.[Ss]ecrets/,
      /org\.freedesktop\.systemd1/,
    ];
    for (const arg of finishArgs) {
      for (const pattern of forbiddenPatterns) {
        expect(arg).not.toMatch(pattern);
      }
    }
  });

  it("validates desktop entry and AppStream metainfo fields", () => {
    const desktop = read("packaging/flatpak/ai.l0ng.openidea.desktop");
    expect(desktop).toContain(`Name=${tauriConf.productName}`);
    expect(desktop).toContain("Exec=openidea-wrapper @@ %F @@");
    expect(desktop).toContain(`Icon=${tauriConf.identifier}`);
    expect(desktop).toContain(`StartupWMClass=${tauriConf.identifier}`);

    const metainfo = read("packaging/flatpak/ai.l0ng.openidea.metainfo.xml");
    expect(metainfo).toContain(`<id>${tauriConf.identifier}</id>`);
    expect(metainfo).toContain(`<launchable type="desktop-id">${tauriConf.identifier}.desktop</launchable>`);
    expect(metainfo).toContain(`<project_license>${tauriConf.bundle?.license}</project_license>`);
    expect(metainfo).toContain('<content_rating type="oars-1.1" />');
  });

  it("configures release-build.yml to build x86_64 and aarch64 Flatpaks before updater-manifest", () => {
    const releaseWorkflowText = read(".github/workflows/release-build.yml");
    const releaseWorkflow = parseYaml(releaseWorkflowText) as {
      jobs: Record<
        string,
        {
          needs?: string | string[];
          strategy?: { matrix?: { include?: Array<{ arch?: string; os?: string }> } };
        }
      >;
    };

    const flatpakJob = releaseWorkflow.jobs.flatpak;
    expect(flatpakJob).toBeDefined();
    expect(flatpakJob?.needs).toBe("build");
    const arches = flatpakJob?.strategy?.matrix?.include?.map((entry) => entry.arch) ?? [];
    expect(arches).toEqual(expect.arrayContaining(["x86_64", "aarch64"]));

    // Keep updater-manifest last so updater-manifest.test.ts can slice it cleanly.
    const flatpakIndex = releaseWorkflowText.indexOf("\n  flatpak:");
    const updaterIndex = releaseWorkflowText.indexOf("\n  updater-manifest:");
    expect(flatpakIndex).toBeGreaterThan(-1);
    expect(updaterIndex).toBeGreaterThan(flatpakIndex);
  });

  it("passes bash syntax checks on Flatpak helper scripts", () => {
    execFileSync("bash", [
      "-n",
      resolve(rootDir, "packaging/flatpak/openidea-wrapper.sh"),
      resolve(rootDir, "packaging/flatpak/build-bundle.sh"),
    ]);
  });

  it("metadata audit regexes in build-bundle.sh catch first-position and trailing bypasses while allowing scoped entries", () => {
    const script = read("packaging/flatpak/build-bundle.sh");
    const matches = [...script.matchAll(/^\s+'(\^(?:filesystems|devices|sockets)=[^']+)'/gm)].map(
      (m) => new RegExp(m[1]!),
    );
    expect(matches).toHaveLength(3);

    const anyMatch = (line: string) => matches.some((re) => re.test(line));
    for (const forbidden of [
      "filesystems=host;",
      "filesystems=home;",
      "filesystems=xdg-config/foo;home:ro;",
      "devices=all;",
      "sockets=x11;",
      "sockets=wayland;session-bus;",
      "sockets=pulseaudio;system-bus;",
    ]) {
      expect(anyMatch(forbidden), `expected audit regexes to reject: ${forbidden}`).toBe(true);
    }

    for (const allowed of [
      "devices=dri;",
      "sockets=wayland;fallback-x11;pulseaudio;ssh-auth;",
      "filesystems=xdg-documents/Projects:rw;",
    ]) {
      expect(anyMatch(allowed), `expected audit regexes to allow: ${allowed}`).toBe(false);
    }
  });
});
