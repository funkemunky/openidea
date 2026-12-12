import type { ComponentType } from "react";
import { installLocaleSync } from "./features/app/locale";
import { activateSettingsPages as githubPages } from "./features/github/settingsPages";
import { activateSettingsWindow } from "./features/settings/settingsWindow";
import { SettingsWindow } from "./features/settings/window/SettingsWindow";
import { activateAskpassPrompts } from "./features/ssh/askpassPrompts";
import { activateSettingsPages as vcsPages } from "./features/vcs/settingsPages";
import { activateList } from "./windowBoot";
import { provideEmbeddedTerminal } from "./workbench/contributions";

/** The GitHub CLI sign-in dialog loads its terminal on demand. */
function embeddedTerminal(): () => void {
  provideEmbeddedTerminal(async (host, options) =>
    (await import("./features/terminal/embedded")).createEmbeddedTerminal(host, options),
  );
  return () => provideEmbeddedTerminal(undefined);
}

/**
 * Native Settings window of project window `parent`: only the settings pages
 * (no workbench, project services, CodeMirror editors or tool windows).
 */
export function bootSettingsWindow(parent: string): ComponentType {
  activateList("settings pages", [
    ["locale", installLocaleSync],
    ["settings", () => activateSettingsWindow(parent)],
    ["github sign-in terminal", embeddedTerminal],
    ["vcs", vcsPages],
    ["github", githubPages],
    // Test Connection may ask for an SSH key's passphrase here.
    ["askpass", activateAskpassPrompts],
  ]);
  return SettingsWindow;
}
