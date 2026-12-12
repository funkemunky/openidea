import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/workbench/messages", () => ({ ask: vi.fn(), confirm: vi.fn() }));
const projectCurrent = vi.fn();
const windowOpenProject = vi.fn();
const windowGroupJoin = vi.fn();
const windowGroupSelect = vi.fn();
const windowTakeLaunch = vi.fn();
const windowCompleteLaunch = vi.fn();
const cancelClose = vi.fn();
const notify = vi.fn();
const listen = vi.fn();
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen }),
}));
const holdSplash = vi.fn();
vi.mock("@/platform/splash", () => ({ holdSplash: (...a: unknown[]) => holdSplash(...a) }));
// Paths ending in `.txt` are files, the rest folders; `/gone` does not exist.
const fsEntryKind = vi.fn(async (p: string) =>
  p === "/gone"
    ? { status: "error", error: { kind: "notFound", message: "gone" } }
    : ok(p.endsWith(".txt") ? "file" : "dir"),
);
const openProject = vi.fn(async (path: string) => {
  const project = { root: path, name: path, trusted: true, isGit: false, settings: {} };
  useProject.setState({ project, lightEdit: false } as never);
  return project;
});

vi.mock("@/platform/ipc", async (orig) => {
  const real = await orig<typeof import("@/platform/ipc")>();
  return {
    ...real,
    isTauri: () => true,
    commands: {
      ...real.commands,
      projectCurrent: () => projectCurrent(),
      windowOpenProject: (...a: unknown[]) => windowOpenProject(...a),
      windowGroupJoin: (...a: unknown[]) => windowGroupJoin(...a),
      windowGroupSelect: (...a: unknown[]) => windowGroupSelect(...a),
      windowTakeLaunch: () => windowTakeLaunch(),
      windowCompleteLaunch: () => windowCompleteLaunch(),
      fsEntryKind: (p: string) => fsEntryKind(p),
    },
  };
});
vi.mock("@/platform/project", async (orig) => {
  const real = await orig<typeof import("@/platform/project")>();
  return { ...real, confirmLeaveProject: vi.fn(real.confirmLeaveProject), openProject: (p: string) => openProject(p) };
});
const diffs: unknown[] = [];
const openDiff = vi.fn(async (data: unknown) => void diffs.push(data));
vi.mock("@/features/vcs/diffInput", () => ({ openVcsDiff: (data: unknown) => openDiff(data) }));

const { openProjectInWindow, consumeLaunch, installLaunchHandling, openPaths, openProjectWithPolicy, windowActions } =
  await import("../windows");
const { useProject, startupLaunchHandled, confirmLeaveProject } = await import("@/platform/project");
const { provideEditorService, provideNotificationService } = await import("@/workbench/contributions");
const { ask } = await import("@/workbench/messages");
const { IpcError } = await import("@/platform/ipc");
provideNotificationService({ notify });

const opened: string[] = [];
let activePath: string | null = null;
const openEditorFile = vi.fn<import("@/workbench/contributions").EditorService["openFile"]>(
  async (path, options) =>
    void opened.push(
      `${path}${options?.focus ? " (focus)" : ""}${options?.selection ? ` @${options.selection.line}:${options.selection.col}` : ""}`,
    ),
);
provideEditorService({
  openFile: openEditorFile,
  openInput: async () => {},
  activePath: () => activePath,
  activeCursor: () => null,
  saveAll: async () => {},
  cancelClose,
});

const ok = (data: unknown) => ({ status: "ok", data });
const projectState = (root: string) => ({ project: { root, name: root, trusted: true, isGit: false, settings: {} } });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  vi.mocked(ask).mockReset().mockResolvedValue({ button: "same", checked: false });
  projectCurrent.mockReset();
  for (const f of [windowOpenProject, windowGroupJoin, windowGroupSelect, windowTakeLaunch]) f.mockReset();
  windowGroupJoin.mockResolvedValue(ok(null));
  windowGroupSelect.mockResolvedValue(ok(null));
  windowTakeLaunch.mockResolvedValue(null);
  windowCompleteLaunch.mockReset().mockResolvedValue(ok(null));
  openProject.mockClear();
  cancelClose.mockClear();
  vi.mocked(confirmLeaveProject).mockClear();
  notify.mockClear();
  listen.mockReset();
  holdSplash.mockClear();
  openEditorFile.mockClear();
  openDiff.mockClear();
  opened.length = 0;
  diffs.length = 0;
  activePath = null;
  useProject.setState({ project: null, lightEdit: false, settings: null, opening: false, openingPath: null } as never);
});

describe("openProjectInWindow", () => {
  it("opens in this window when the backend says `current`", async () => {
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    await openProjectInWindow("/p/a", false);
    expect(windowOpenProject).toHaveBeenCalledWith("/p/a", false, [], false);
    expect(openProject).toHaveBeenCalledWith("/p/a");
  });

  it("asks for a new window when this one already has a project", async () => {
    useProject.setState(projectState("/p/b") as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "opened", label: "project-1" }));
    await openProjectInWindow("/p/a", false);
    expect(windowOpenProject).toHaveBeenCalledWith("/p/a", true, [], false);
    expect(openProject).not.toHaveBeenCalled();
  });

  it("does nothing locally when another window was focused", async () => {
    windowOpenProject.mockResolvedValue(ok({ kind: "focused", label: "main" }));
    await openProjectInWindow("/p/a", true);
    expect(openProject).not.toHaveBeenCalled();
  });
});

describe("replacing a project in this window", () => {
  it("opens a previously attached folder as its own project", async () => {
    const state = projectState("/a");
    useProject.setState({
      project: { ...state.project, workspace: { version: 1, name: "A", projects: ["/a", "/b"] } },
      settings: { general: { openProjectIn: "same" } },
    } as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    await openProjectWithPolicy("/b");
    expect(windowOpenProject).toHaveBeenCalledWith("/b", false, [], false);
    expect(openProject).toHaveBeenCalledWith("/b");
  });

  it.each([
    new Error("local folder unavailable"),
    new IpcError({ kind: "cancelled", message: "Project opening cancelled" }),
  ])("releases the close decision after opening fails or is cancelled: %s", async (error) => {
    useProject.setState({
      ...projectState("/remote"),
      settings: { general: { openProjectIn: "same" } },
    } as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    openProject.mockRejectedValueOnce(error);
    await openProjectWithPolicy("/local");
    expect(cancelClose).toHaveBeenCalledOnce();
    expect(useProject.getState().project?.root).toBe("/remote");
    await openProjectWithPolicy("/local");
    expect(useProject.getState().project?.root).toBe("/local");
  });
});

describe("a recent project opened with a modifier key", () => {
  it.each([
    ["same", "new"],
    ["new", "same"],
    ["ask", "new"],
    ["ask", "same"],
  ] as const)("opens in the chosen window over 'Open project in: %s' without asking", async (policy, override) => {
    const newWindow = override === "new";
    useProject.setState({ ...projectState("/p/a"), settings: { general: { openProjectIn: policy } } } as never);
    windowOpenProject.mockResolvedValue(ok(newWindow ? { kind: "opened", label: "project-2" } : { kind: "current" }));
    await openProjectWithPolicy("/p/b", [], override);
    expect(windowOpenProject).toHaveBeenCalledWith("/p/b", newWindow, [], false);
    expect(ask).not.toHaveBeenCalled();
    // Only the current window takes the project here; a new one leaves this project alone.
    expect(openProject.mock.calls).toEqual(newWindow ? [] : [["/p/b"]]);
  });

  it("opens a new window from a window that has no project", async () => {
    windowOpenProject.mockResolvedValue(ok({ kind: "opened", label: "project-2" }));
    await openProjectWithPolicy("/p/b", [], "new");
    expect(windowOpenProject).toHaveBeenCalledWith("/p/b", true, [], false);
    expect(openProject).not.toHaveBeenCalled();
  });

  it("keeps asking for a plain open", async () => {
    useProject.setState({ ...projectState("/p/a"), settings: { general: { openProjectIn: "ask" } } } as never);
    vi.mocked(ask).mockResolvedValue({ button: "cancel", checked: false });
    await openProjectWithPolicy("/p/b");
    expect(ask).toHaveBeenCalledOnce();
    expect(windowOpenProject).not.toHaveBeenCalled();
  });

  it("takes the window from the Open Recent action's argument", async () => {
    useProject.setState({ ...projectState("/p/a"), settings: { general: { openProjectIn: "same" } } } as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "opened", label: "project-2" }));
    const action = windowActions().find((a) => a.id === "file.openRecentProject")!;
    await action.run({ arg: { path: "/p/b", window: "new" } } as never);
    expect(windowOpenProject).toHaveBeenLastCalledWith("/p/b", true, [], false);
    await action.run({ arg: "/p/b" } as never);
    expect(windowOpenProject).toHaveBeenLastCalledWith("/p/b", false, [], false);
  });
});

describe("opening dropped paths", () => {
  it("opens the folder and ignores files", async () => {
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    await openPaths(["/x/a.txt", "/work/app"], async (p) => p === "/work/app");
    expect(openProject).toHaveBeenCalledWith("/work/app");
    expect(opened).toEqual([]);
  });

  it("ignores a path that is not a folder", async () => {
    await openPaths(["/x/a.txt"], async () => false);
    expect(openProject).not.toHaveBeenCalled();
  });
});

describe("launch", () => {
  it("subscribes before taking a launch received while the listener is registering", async () => {
    const registered = deferred();
    const unlisten = vi.fn();
    listen.mockImplementationOnce(async () => {
      await registered.promise;
      windowTakeLaunch.mockResolvedValueOnce({ project: "/p", files: ["/p/late.cs"] });
      return unlisten;
    });
    const dispose = installLaunchHandling();
    try {
      await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
      expect(windowTakeLaunch).not.toHaveBeenCalled();
      registered.resolve();
      await startupLaunchHandled();
      expect(openProject).toHaveBeenCalledWith("/p");
      expect(opened).toEqual([]);
    } finally {
      registered.resolve();
      await startupLaunchHandled();
      dispose();
    }
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("does not consume a launch after disposal while the listener is registering", async () => {
    const registered = deferred();
    const unlisten = vi.fn();
    listen.mockImplementationOnce(async () => {
      await registered.promise;
      return unlisten;
    });
    windowTakeLaunch.mockResolvedValueOnce({ project: "/p", files: ["/p/a.cs"] });
    const dispose = installLaunchHandling();
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
    dispose();
    registered.resolve();
    await startupLaunchHandled();
    expect(unlisten).toHaveBeenCalledOnce();
    expect(windowTakeLaunch).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
  });

  it("uncovers the splash once the launch project starts opening, not only when it finishes", async () => {
    const opening = deferred();
    openProject.mockImplementationOnce(async (path) => {
      useProject.setState({ opening: true, openingPath: path } as never);
      await opening.promise;
      const state = projectState(path);
      useProject.setState({ ...state, opening: false, openingPath: null, lightEdit: false } as never);
      return state.project;
    });
    listen.mockResolvedValue(() => {});
    windowTakeLaunch.mockResolvedValueOnce({ project: "/p", files: [] });
    const dispose = installLaunchHandling();
    try {
      const shown = holdSplash.mock.calls[0]![0] as Promise<void>;
      await vi.waitFor(() => expect(openProject).toHaveBeenCalledOnce());
      // The project is still opening, yet the splash hold has already released.
      await shown;
      expect(useProject.getState().opening).toBe(true);
    } finally {
      opening.resolve();
      await startupLaunchHandled();
      dispose();
    }
  });

  it("uncovers the splash when launch setup fails", async () => {
    listen.mockRejectedValueOnce(new Error("listener unavailable"));
    const dispose = installLaunchHandling();
    try {
      await holdSplash.mock.calls[0]![0];
      await startupLaunchHandled();
      expect(windowTakeLaunch).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("opens the pending project once", async () => {
    windowTakeLaunch.mockResolvedValueOnce({ project: "/p/launch", files: [] }).mockResolvedValueOnce(null);
    await consumeLaunch();
    await consumeLaunch();
    expect(openProject).toHaveBeenCalledTimes(1);
    expect(openProject).toHaveBeenCalledWith("/p/launch");
    expect(windowCompleteLaunch).toHaveBeenCalledOnce();
  });
});

describe("Project tabs", () => {
  it("opens the project directly into this window's tab group", async () => {
    useProject.setState(projectState("/p/a"));
    vi.mocked(ask).mockResolvedValueOnce({ button: "tab", checked: false });
    windowOpenProject.mockResolvedValue(ok({ kind: "opened", label: "main-2" }));
    await openProjectWithPolicy("/p/b");
    expect(windowOpenProject).toHaveBeenCalledWith("/p/b", true, [], true);
    expect(windowGroupJoin).not.toHaveBeenCalled();
    // The new window opens its project, and this window keeps its project.
    expect(opened).toEqual([]);
    expect(openProject).not.toHaveBeenCalled();
    expect(confirmLeaveProject).not.toHaveBeenCalled();
  });
  it("groups the window that already has the project", async () => {
    useProject.setState(projectState("/p/a"));
    vi.mocked(ask).mockResolvedValueOnce({ button: "tab", checked: false });
    windowOpenProject.mockResolvedValue(ok({ kind: "focused", label: "main-3" }));
    await openProjectWithPolicy("/p/b");
    expect(windowOpenProject).toHaveBeenCalledWith("/p/b", true, [], true);
  });
  it("reports a window it could not group", async () => {
    useProject.setState(projectState("/p/a"));
    vi.mocked(ask).mockResolvedValueOnce({ button: "tab", checked: false });
    windowOpenProject.mockRejectedValueOnce(new Error("Window closed"));
    await openProjectWithPolicy("/p/b");
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error", body: "Window closed" }));
  });
  it("keeps project-tab actions enabled while a project is opening in a grouped tab", async () => {
    const { executeAction, isActionEnabled, isActionKeyEnabled, registerActions } = await import("@/platform/actions");
    const { useWindowGroup } = await import("@/platform/windowGroups");
    const dispose = registerActions(windowActions());
    try {
      useProject.setState({ project: null, opening: true, openingPath: "/other/idea" } as never);
      useWindowGroup.setState({
        tabs: [
          { label: "main", name: "local", root: "/local", current: false },
          { label: "project-1", name: "idea", root: "/other/idea", current: true },
        ],
      });
      const tabActionIds = [
        "window.selectTab",
        "window.nextTab",
        "window.previousTab",
        "window.closeTab",
        "window.closeOtherTabs",
        "window.closeTabsToLeft",
        "window.closeTabsToRight",
        "window.detachTab",
        "window.reorderTabs",
        "window.setTabColor",
      ];
      for (const id of tabActionIds) {
        const action = windowActions().find((a) => a.id === id)!;
        expect(isActionEnabled(action), id).toBe(true);
        expect(isActionKeyEnabled(action), id).toBe(true);
      }
      expect(isActionEnabled(windowActions().find((a) => a.id === "window.new")!)).toBe(false);
      expect(await executeAction("window.selectTab", "main")).toBe(true);
      expect(windowGroupSelect).toHaveBeenCalledWith("main");

      // Outside a window group, tab actions still honour `when: "windowGrouped"`.
      useWindowGroup.setState({ tabs: [] });
      expect(isActionEnabled(windowActions().find((a) => a.id === "window.selectTab")!)).toBe(false);
    } finally {
      dispose();
      useWindowGroup.setState({ tabs: [] });
      useProject.setState({ project: null, opening: false, openingPath: null } as never);
    }
  });
});

describe("explicit project-window requests", () => {
  it("honours current-window requests even when a project is already open", async () => {
    useProject.setState(projectState("/p/old") as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    const action = windowActions().find((a) => a.id === "file.openProjectPath")!;
    await action.run({ arg: { path: "/p/new", newWindow: false } } as never);
    expect(windowOpenProject).toHaveBeenCalledWith("/p/new", false, [], false);
    expect(openProject).toHaveBeenCalledWith("/p/new");
  });
  it("opens a new window without replacing the current project", async () => {
    useProject.setState(projectState("/p/old") as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "opened", label: "project-1" }));
    const action = windowActions().find((a) => a.id === "file.openProjectPath")!;
    await action.run({ arg: { path: "/p/new", newWindow: true } } as never);
    expect(windowOpenProject).toHaveBeenCalledWith("/p/new", true, [], false);
    expect(openProject).not.toHaveBeenCalled();
    expect(useProject.getState().project?.root).toBe("/p/old");
  });
  it("keeps the ordinary unsaved-change guard for current-window opens", async () => {
    const { provideLeaveProjectGuard } = await import("@/platform/project");
    const dispose = provideLeaveProjectGuard(async () => false);
    useProject.setState(projectState("/p/old") as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    try {
      const action = windowActions().find((a) => a.id === "file.openProjectPath")!;
      await action.run({ arg: { path: "/p/new", newWindow: false } } as never);
      expect(openProject).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});

describe("opening project windows", () => {
  const openProjectPath = (arg: unknown) =>
    windowActions()
      .find((a) => a.id === "file.openProjectPath")!
      .run({ arg } as never);
  const newWindowEntries: [string, () => unknown][] = [
    ["Open… from a project window", () => openProjectInWindow("/p/b", false)],
    ["Open in New Window", () => openProjectInWindow("/p/b", true)],
    ["Open project in: New Window", () => openProjectWithPolicy("/p/b")],
    ["an explicit new-window request", () => openProjectPath({ path: "/p/b", newWindow: true })],
  ];

  it.each(newWindowEntries)("%s opens without a trust prompt", async (_, open) => {
    useProject.setState({ ...projectState("/p/a"), settings: { general: { openProjectIn: "new" } } } as never);
    windowOpenProject.mockResolvedValue(ok({ kind: "opened", label: "project-1" }));
    await open();
    expect(windowOpenProject).toHaveBeenCalledWith("/p/b", true, [], false);
  });

  it("opens in this window after leaving its current project", async () => {
    windowOpenProject.mockResolvedValue(ok({ kind: "current" }));
    await openProjectInWindow("/p/b", false);
    expect(windowOpenProject).toHaveBeenCalledWith("/p/b", false, [], false);
    expect(openProject).toHaveBeenCalledWith("/p/b");
  });
});
