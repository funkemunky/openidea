import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ round: vi.fn(), plan: vi.fn(), dialog: vi.fn() }));
vi.mock("../ops", async (original) => ({
  ...(await original<typeof import("../ops")>()),
  runRemoteRound: mocks.round,
  saveAll: async () => {},
}));
vi.mock("@/platform/ipc", async (original) => {
  const real = await original<typeof import("@/platform/ipc")>();
  return { ...real, commands: { ...real.commands, vcsProjectUpdatePlan: mocks.plan } };
});
vi.mock("../dialogs", async (original) => ({
  ...(await original<typeof import("../dialogs")>()),
  openDialog: mocks.dialog,
}));

import { useProject } from "@/platform/project";
import { showUpdateDialog } from "../remoteUi";
import { useVcs } from "../store";

const project = { root: "/p", name: "p", trusted: true } as never;

function roots(kinds: Record<string, "git">) {
  useProject.setState({ project });
  useVcs.setState({ roots: Object.keys(kinds), kinds, root: "/p", repo: Object.keys(kinds)[0] ?? null });
}

afterEach(() => {
  vi.clearAllMocks();
  useVcs.setState({ roots: [], kinds: {}, repo: null });
});

describe("Update Project", () => {
  it("shows options and plans all Git repositories when confirmation is disabled", async () => {
    roots({ "/p/app": "git", "/p/lib": "git" });
    mocks.plan.mockResolvedValue({
      status: "ok",
      data: [
        { root: "/p/app", parent: null, detachedSubmodule: false },
        { root: "/p/lib", parent: null, detachedSubmodule: false },
      ],
    });
    showUpdateDialog({});
    expect(mocks.dialog).toHaveBeenCalledTimes(1);
    expect(mocks.round).not.toHaveBeenCalled();
    useProject.setState({ project, settings: { vcs: { confirmation: { showUpdateOptions: false } } } as never });
    showUpdateDialog({});
    await vi.waitFor(() => expect(mocks.round).toHaveBeenCalled());
    expect(mocks.plan).toHaveBeenCalledWith([]);
    expect(mocks.round.mock.calls[0]![0]).toEqual([
      { repo: "/p/app", parent: null, op: { op: "updateProjectBranch", rebase: false } },
      { repo: "/p/lib", parent: null, op: { op: "updateProjectBranch", rebase: false } },
    ]);
  });
});
