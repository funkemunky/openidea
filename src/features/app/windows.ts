/**
 * Multi-window: one project per window. New windows are created by the
 * backend (`window_open_project` / `window_new`) and told what to open via a
 * pending launch, taken here on startup and on `openidea://launch`.
 *
 */
import type { Action } from "@/platform/actions";
import { t } from "@/platform/i18n";
import { call, commands, isCancelled, isTauri } from "@/platform/ipc";
import { isWebMode } from "@/platform/webBridge";
import { basename, confirmLeaveProject, openProject, provideStartupLaunch, useProject } from "@/platform/project";
import { holdSplash } from "@/platform/splash";
import { maybeEditorService, notifications } from "@/workbench/contributions";
import { chooseProjectWindow, type ProjectWindowOverride } from "@/workbench/projectWindow";
import { openTabColorPicker } from "@/workbench/TabColorPicker";
import { cycleWindowTab, useWindowGroup } from "@/platform/windowGroups";
import { sharedWindowActions } from "./sharedWindowActions";

export const LAUNCH_EVENT = "openidea://launch";

function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

function desktopOnly(): boolean {
  if (isTauri()) return false;
  notifications().notify({ level: "warning", title: t("app.window.desktopOnly") });
  return true;
}

function openFailed(path: string, e: unknown) {
  if (isCancelled(e)) return;
  notifications().notify({
    level: "error",
    title: t("app.window.openFailed", { name: basename(path) }),
    body: errorText(e),
    key: `app.open:${path}`,
  });
}

/** Opens project `path` in this window; true once it is this window's project. */
async function openHere(path: string): Promise<boolean> {
  if (useProject.getState().project?.root === path) return true;
  if (!(await confirmLeaveProject())) return false;
  try {
    await openProject(path);
    return true;
  } catch (e) {
    maybeEditorService()?.cancelClose?.();
    openFailed(path, e);
    return false;
  }
}

const pathIsDir = (path: string) => call(commands.fsReadDir(path)).then(() => true);

/** Opens the first repository folder from dropped paths. */
export async function openPaths(
  paths: readonly string[],
  isDir: (path: string) => Promise<boolean> = pathIsDir,
): Promise<void> {
  const kinds = await Promise.all(paths.map((path) => isDir(path).catch(() => false)));
  const folder = paths.find((_, index) => kinds[index]);
  if (folder) await openProjectWithPolicy(folder);
}

async function openProjectWindow(path: string, newWindow: boolean, _files: readonly string[] = [], inTab = false) {
  return call(commands.windowOpenProject(path, newWindow, [], inTab));
}

/**
 * Opens `path`, focusing the window that already has it. `newWindow`: always a
 * new window; otherwise this window unless it already has a project.
 */
export async function openProjectInWindow(path: string, newWindow: boolean, files: readonly string[] = []) {
  if (desktopOnly()) return;
  const s = useProject.getState();
  const inNew = newWindow || s.project !== null;
  if (inNew && isWebMode()) {
    const url = new URL(window.location.href);
    url.searchParams.set("project", path);
    url.searchParams.set("newWindow", "1");
    const opened = window.open(url.toString(), "_blank", "noopener");
    if (opened) return;
  }
  try {
    const outcome = await openProjectWindow(path, inNew, files);
    if (outcome.kind === "current") await openHere(path);
  } catch (e) {
    openFailed(path, e);
  }
}

/**
 * Opens `path` following "Open project in" when this window already has a
 * project. `override` (a modifier key on a recent project) picks the window instead.
 */
export async function openProjectWithPolicy(
  path: string,
  files: readonly string[] = [],
  override?: ProjectWindowOverride | null,
): Promise<void> {
  if (desktopOnly()) return;
  const { project: current } = useProject.getState();
  if (!current) return openProjectInWindow(path, override === "new", files);
  if (current?.root === path) return;
  const mode = override ?? (await chooseProjectWindow(basename(path)));
  if (!mode) return;
  if (mode === "new") return openProjectInWindow(path, true, files);
  if (mode === "tab") {
    await openProjectTab(path, files);
    return;
  }
  try {
    // A window that already has the project is focused instead.
    const outcome = await call(commands.windowOpenProject(path, false, [], false));
    if (outcome.kind === "current") await openHere(path);
  } catch {
    await openHere(path);
  }
}

/** What the recent lists pass to `file.openRecentProject`: the path, plus the window a modifier key picked. */
function recentProjectArg(arg: unknown): { path: string; window: ProjectWindowOverride | null } | null {
  if (typeof arg === "string") return { path: arg, window: null };
  if (!arg || typeof arg !== "object" || !("path" in arg) || typeof arg.path !== "string") return null;
  const { window } = arg as { window?: unknown };
  return { path: arg.path, window: window === "new" || window === "same" ? window : null };
}

/** Opens `path` as a new project tab of this window: a window of its own, joined into this window's group. */
async function openProjectTab(path: string, files: readonly string[]): Promise<void> {
  try {
    await openProjectWindow(path, true, files, true);
  } catch (e) {
    openFailed(path, e);
  }
}

/** System Settings › Project › "Default directory" for folder pickers. */
export function defaultProjectDirectory(): string | undefined {
  return useProject.getState().settings?.general?.defaultProjectDirectory?.trim() || undefined;
}

async function pickFolder(title: string): Promise<string | null> {
  const { open } = await import("@/platform/dialog");
  const picked = await open({ directory: true, multiple: false, title, defaultPath: defaultProjectDirectory() });
  const path = Array.isArray(picked) ? picked[0] : picked;
  return path ?? null;
}

/** Takes this window's pending launch (if any) and opens its project, files or diff pair. */
let launchQueue: Promise<void> = Promise.resolve();
export function consumeLaunch(): Promise<void> {
  const request = launchQueue.then(consumePendingLaunch);
  launchQueue = request.catch(() => {});
  return request;
}

async function consumePendingLaunch(): Promise<void> {
  if (!isTauri()) return;
  const launch = await commands.windowTakeLaunch().catch(() => null);
  if (!launch) return;
  try {
    // Session restoration may already be opening this window's project.
    if (useProject.getState().opening) {
      await new Promise<void>((resolve) => {
        const off = useProject.subscribe((state) => {
          if (!state.opening) {
            off();
            resolve();
          }
        });
      });
    }
    if (launch.project) await openHere(launch.project);
  } finally {
    await call(commands.windowCompleteLaunch());
  }
}

/** Closes the project tabs on `side` of the `arg` tab (default: the current one), keeping that tab. */
function closeProjectTabs(side: "others" | "left" | "right"): Action["run"] {
  return async ({ arg }) => {
    const tabs = useWindowGroup.getState().tabs;
    const keep = typeof arg === "string" ? arg : tabs.find((tab) => tab.current)?.label;
    const index = tabs.findIndex((tab) => tab.label === keep);
    if (!keep || index < 0) return;
    const labels = tabs
      .filter((_, i) => (side === "left" ? i < index : side === "right" ? i > index : i !== index))
      .map((tab) => tab.label);
    if (labels.length) await call(commands.windowGroupCloseTabs(keep, labels));
  };
}

export function windowActions(): Action[] {
  return [
    {
      id: "window.mergeAllWindows",
      title: "Merge All Project Windows",
      category: t("app.category.window"),
      when: "projectOpen",
      run: async () => {
        if (!desktopOnly()) await call(commands.windowGroupMerge());
      },
    },
    {
      id: "window.detachTab",
      title: "Move Tab to New Window",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: async ({ arg }) => {
        const label = typeof arg === "string" ? arg : useWindowGroup.getState().tabs.find((tab) => tab.current)?.label;
        if (label) await call(commands.windowGroupDetach(label));
      },
    },
    {
      id: "window.setTabColor",
      title: "Change Project Color…",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: ({ arg }) => {
        const tabs = useWindowGroup.getState().tabs;
        const label = typeof arg === "string" ? arg : tabs.find((tab) => tab.current)?.label;
        const tab = tabs.find((t) => t.label === label);
        if (!tab?.root) return;
        const colorName = tab.name;
        const rect = document.querySelector(`[data-project-tab="${CSS.escape(tab.label)}"]`)?.getBoundingClientRect();
        openTabColorPicker({
          root: tab.root,
          name: colorName,
          x: rect ? rect.left : window.innerWidth / 2 - 110,
          y: rect ? rect.bottom : 64,
        });
      },
    },
    {
      id: "window.selectTab",
      title: "Select Project Tab",
      hidden: true,
      when: "windowGrouped",
      whileProjectOpens: true,
      run: async ({ arg }) => {
        if (typeof arg === "string") await call(commands.windowGroupSelect(arg));
      },
    },
    {
      id: "window.closeTab",
      title: "Close Project Tab",
      hidden: true,
      when: "windowGrouped",
      whileProjectOpens: true,
      run: async ({ arg }) => {
        if (typeof arg === "string") await call(commands.windowGroupClose(arg));
      },
    },
    {
      id: "window.closeOtherTabs",
      title: "Close Other Project Tabs",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: closeProjectTabs("others"),
    },
    {
      id: "window.closeTabsToLeft",
      title: "Close Project Tabs to the Left",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: closeProjectTabs("left"),
    },
    {
      id: "window.closeTabsToRight",
      title: "Close Project Tabs to the Right",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: closeProjectTabs("right"),
    },
    {
      id: "window.reorderTabs",
      title: "Reorder Project Tabs",
      hidden: true,
      when: "windowGrouped",
      whileProjectOpens: true,
      run: async ({ arg }) => {
        if (Array.isArray(arg) && arg.every((v) => typeof v === "string")) await call(commands.windowGroupReorder(arg));
      },
    },
    {
      id: "window.nextTab",
      title: "Next Project Tab",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: () => cycleWindowTab(true),
    },
    {
      id: "window.previousTab",
      title: "Previous Project Tab",
      category: t("app.category.window"),
      when: "windowGrouped",
      whileProjectOpens: true,
      run: () => cycleWindowTab(false),
    },
    {
      id: "file.openInNewWindow",
      title: t("app.action.openInNewWindow"),
      category: t("app.category.file"),
      icon: "folder-open",
      keywords: ["window", "project", "folder"],
      run: async (c) => {
        if (desktopOnly()) return;
        const path = typeof c.arg === "string" ? c.arg : await pickFolder(t("app.window.pickTitle"));
        if (path) await openProjectInWindow(path, true);
      },
    },
    {
      // The recent lists pass `{ path, window }` when a modifier key picks the window.
      id: "file.openRecentProject",
      title: t("app.action.openRecentProject"),
      category: t("app.category.file"),
      hidden: true,
      run: async (c) => {
        const recent = recentProjectArg(c.arg);
        if (!recent) return;
        return openProjectWithPolicy(recent.path, [], recent.window);
      },
    },
    {
      // Used by File › Open… once a folder is picked.
      id: "file.openProjectPath",
      title: "Open Project Path",
      category: t("app.category.file"),
      hidden: true,
      run: async (c) => {
        if (typeof c.arg === "string") return openProjectWithPolicy(c.arg);
        const arg = c.arg as { path?: unknown; newWindow?: unknown } | null;
        if (!arg || typeof arg.path !== "string" || typeof arg.newWindow !== "boolean") return;
        try {
          const outcome = await openProjectWindow(arg.path, arg.newWindow);
          if (outcome.kind === "current") await openHere(arg.path);
        } catch (error) {
          openFailed(arg.path, error);
        }
      },
    },
    {
      id: "window.new",
      title: t("app.action.newWindow"),
      category: t("app.category.window"),
      run: async () => {
        if (desktopOnly()) return;
        await call(commands.windowNew()).catch((e) =>
          notifications().notify({ level: "error", title: t("app.action.newWindow"), body: errorText(e) }),
        );
      },
    },
    ...sharedWindowActions(),
  ];
}

export function installLaunchHandling(): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;
  const launch = import("@tauri-apps/api/webviewWindow").then(async ({ getCurrentWebviewWindow }) => {
    const off = await getCurrentWebviewWindow().listen(LAUNCH_EVENT, () => {
      if (!disposed) void consumeLaunch().catch(console.warn);
    });
    if (disposed) off();
    else {
      unlisten = off;
      // Subscribe before taking pending files so launches during startup aren't missed.
      await consumeLaunch();
    }
  });
  provideStartupLaunch(launch);
  // Uncover once the launch project starts opening — the opening view shows the title bar and its
  // own progress — rather than holding the splash over it until the project is fully open.
  const shown = new Promise<void>((resolve) => {
    const done = () => {
      off();
      resolve();
    };
    const off = useProject.subscribe((s) => {
      if (s.openingPath !== null) done();
    });
    if (useProject.getState().openingPath !== null) done();
    void launch.then(done, done);
  });
  holdSplash(shown);
  return () => {
    disposed = true;
    unlisten?.();
  };
}
