import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileStatus } from "@/bindings";

const stage = vi.hoisted(() => vi.fn(async () => ({ status: "ok", data: null })));
const ignore = vi.hoisted(() => vi.fn(async () => ({ status: "ok", data: [] })));
const notify = vi.hoisted(() => vi.fn());

vi.mock("@/platform/ipc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/platform/ipc")>();
  return {
    ...real,
    commands: {
      ...real.commands,
      vcsStage: stage,
      vcsAddToIgnore: ignore,
      vcsStatus: async () => ({ status: "ok", data: [] }),
      vcsBranchInfo: async () => ({ status: "ok", data: null }),
      vcsRoots: async () => ({ status: "ok", data: [{ root: "/repo", operation: null }] }),
    },
  };
});
vi.mock("@/workbench/contributions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workbench/contributions")>()),
  notifications: () => ({ notify }),
}));
vi.mock("../comparePaths", () => ({ showDirectoryWorkingDiff: async () => false }));
vi.mock("../diffDialog", () => ({ openDiffDialog: vi.fn() }));
vi.mock("../DiffWindow", () => ({ showDiffWindow: vi.fn() }));

import { getAction } from "@/platform/actions";
import { clearContext, setContext } from "@/platform/context";
import { registerVcsActions } from "../actions";
import { setCommitDialogSelection } from "../commitDialogSelection";
import { useCommit } from "../commitStore";
import { useVcs } from "../store";

const fs = (relPath: string, unstaged: FileStatus["unstaged"]): FileStatus => ({
  path: `/repo/${relPath}`,
  relPath,
  staged: null,
  unstaged,
  renamedFrom: null,
});

let unregister: () => void;

beforeEach(() => {
  stage.mockClear();
  ignore.mockClear();
  notify.mockClear();
  const files = [fs("dir/new.ts", "untracked"), fs("dir/sub/n2.ts", "untracked"), fs("dir/tracked.ts", "modified")];
  useVcs.setState({
    root: "/repo",
    roots: ["/repo"],
    status: files,
    byPath: new Map(files.map((f) => [f.path, f])),
    statusLoaded: true,
  });
  unregister = registerVcsActions();
});

afterEach(() => unregister());

const addToVcs = () => getAction("vcs.addToVcs")!;

describe("Add to VCS", () => {
  it("adds the unversioned files below an explicitly selected directory", async () => {
    await addToVcs().run({ arg: ["/repo/dir"], ctx: { vcsAvailable: true } });
    expect(stage).toHaveBeenCalledWith(["/repo/dir/new.ts", "/repo/dir/sub/n2.ts"]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("does not stage files without a selection", async () => {
    await addToVcs().run({ arg: undefined, ctx: { vcsAvailable: true } });
    expect(stage).not.toHaveBeenCalled();
  });

  it("names SVN, not Git, when the addition fails in a working copy", async () => {
    useVcs.setState({ kinds: { "/repo": "subversion" } });
    stage.mockResolvedValueOnce({ status: "error", error: { kind: "other", message: "locked" } } as never);
    await addToVcs().run({ arg: ["/repo/dir"], ctx: { vcsAvailable: true } });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Add 2 files to SVN failed" }));
    useVcs.setState({ kinds: {} });
  });

  it("only adds the unversioned files under an explicit selection", async () => {
    await addToVcs().run({ arg: ["/repo/dir/tracked.ts"], ctx: { vcsAvailable: true } });
    expect(stage).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Nothing to add: the files are already under version control" }),
    );
  });
});

describe("Add to VCS from the modal Commit dialog", () => {
  beforeEach(() => {
    setContext("activeToolWindow", "project");
    useCommit.setState({ selection: [], selectionKeys: [] });
    document.body.innerHTML = '<div data-changes-tree="dialog" tabindex="0"></div>';
    (document.querySelector('[data-changes-tree="dialog"]') as HTMLElement).focus();
    setCommitDialogSelection({ paths: ["/repo/dir/new.ts"], keys: ["unversioned:dir:dir"] });
  });

  afterEach(() => {
    setCommitDialogSelection(null);
    document.body.innerHTML = "";
    clearContext("activeToolWindow");
  });

  it("stages the dialog tree's own selection while that tree has focus", async () => {
    await addToVcs().run({ arg: undefined, ctx: { vcsAvailable: true } });
    expect(stage).toHaveBeenCalledWith(["/repo/dir/new.ts"]);
  });

  it("does not fall back to the shared store on an empty dialog selection", async () => {
    setCommitDialogSelection({ paths: [], keys: [] });
    useCommit.setState({ selection: ["/repo/dir/new.ts"], selectionKeys: ["leftover"] });
    await addToVcs().run({ arg: undefined, ctx: { vcsAvailable: true } });
    expect(stage).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Nothing to add: the files are already under version control" }),
    );
  });

  it("ignores the dialog selection once focus leaves its changes tree", async () => {
    const message = document.createElement("textarea");
    document.body.append(message);
    message.focus();
    await addToVcs().run({ arg: undefined, ctx: { vcsAvailable: true } });
    expect(stage).not.toHaveBeenCalled();
  });
});

describe("Add to .gitignore", () => {
  it("uses explicit selected paths", async () => {
    await getAction("vcs.ignoreShared")!.run({ arg: ["/repo/dir/new.ts"], ctx: { vcsAvailable: true } });
    expect(ignore).toHaveBeenCalledWith(["/repo/dir/new.ts"], "gitignore");
  });
});
