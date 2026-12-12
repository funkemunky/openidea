/**
 * Desktop shell integration: native menu bridge, multi-window, window title,
 * close / quit guards, About, Keymap Reference, logs and i18n wiring.
 */
import { registerOverlay } from "@/workbench/contributions";
import { AboutOverlay } from "./AboutDialog";
import { appActions } from "./appActions";
import { installCloseGuard } from "./closeGuard";
import { TerminationOverlay } from "./termination";
import { KeymapReferenceOverlay } from "./KeymapReference";
import { installLocaleSync, registerLocalizedActions } from "./locale";
import { installMenuBridge } from "./menuBridge";
import { installWindowTitle } from "./title";
import { installLaunchHandling, windowActions } from "./windows";
import { installWindowGroups } from "@/platform/windowGroups";

export function activate(): () => void {
  const disposers = [
    installLocaleSync(),
    registerLocalizedActions(() => [
      ...appActions(),
      ...windowActions().filter(
        ({ id }) =>
          id.startsWith("window.") ||
          ["file.openInNewWindow", "file.openRecentProject", "file.openProjectPath"].includes(id),
      ),
    ]),
    registerOverlay({ id: "app.about", component: AboutOverlay }),
    registerOverlay({ id: "app.keymapReference", component: KeymapReferenceOverlay }),
    registerOverlay({ id: "app.termination", component: TerminationOverlay }),
    installMenuBridge(),
    installWindowTitle(),
    installCloseGuard(),
    installLaunchHandling(),
    installWindowGroups(),
  ];
  return () => {
    disposers.reverse().forEach((d) => d());
  };
}
