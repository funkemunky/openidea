import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  show: vi.fn(),
  read: vi.fn(),
  notify: vi.fn(),
  pick: vi.fn(),
  prompt: vi.fn(),
  openDiff: vi.fn(),
}));
vi.mock("../directoryCompareKind", () => ({ showDirectoryComparison: mocks.show }));
vi.mock("../dialogs", () => ({ promptText: mocks.prompt }));
vi.mock("../diffInput", () => ({ openDiff: mocks.openDiff, openVcsDiff: mocks.openDiff }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.pick }));
vi.mock("@/platform/ipc", async (original) => ({
  ...(await original<typeof import("@/platform/ipc")>()),
  isTauri: () => true,
  commands: { fsEntryKind: mocks.read },
}));
vi.mock("@/workbench/contributions", async (original) => ({
  ...(await original<typeof import("@/workbench/contributions")>()),
  notifications: () => ({ notify: mocks.notify }),
}));
import { getAction, isActionEnabled } from "@/platform/actions";
import { registerCompareActions } from "../compare";

let dispose: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  dispose = registerCompareActions();
  mocks.read.mockImplementation((path: string) =>
    Promise.resolve({ status: "ok", data: path.endsWith(".txt") ? "file" : "dir" }),
  );
});
afterEach(() => dispose());

describe("directory compare actions", () => {
  it("has a stable searchable action and compares explicit directory paths", async () => {
    const action = getAction("diff.compareDirectories")!;
    expect(action.title).toBe("Compare Directories");
    expect(action.hidden).not.toBe(true);
    expect(isActionEnabled(action, { projectOpen: true })).toBe(true);
    await action.run({ ctx: { projectOpen: true }, arg: ["/p/left", "/p/right"] });
    expect(mocks.show).toHaveBeenCalledWith("/p/left", "/p/right");
    await action.run({ ctx: { projectOpen: true }, arg: { paths: ["/x/left", "/x/right"] } });
    expect(mocks.show).toHaveBeenLastCalledWith("/x/left", "/x/right");
  });

  it("rejects mixed selections and does not start a directory comparison", async () => {
    await getAction("diff.compareDirectories")!.run({ ctx: {}, arg: ["/p/left", "/p/file.txt"] });
    expect(mocks.show).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Select two directories to compare" }));
  });

  it("compares two explicitly selected files", async () => {
    await getAction("diff.compareFiles")!.run({ ctx: { projectOpen: true }, arg: ["/p/a.txt", "/p/b.txt"] });
    expect(mocks.openDiff).toHaveBeenCalledWith(expect.objectContaining({ path: "/p/b.txt" }));
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("compares three selected files against the middle one as their base", async () => {
    await getAction("diff.compareFiles")!.run({
      ctx: { projectOpen: true },
      arg: ["/p/a.txt", "/p/base.txt", "/p/b.txt"],
    });
    expect(mocks.openDiff).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/p/b.txt",
        left: expect.objectContaining({ path: "/p/a.txt" }),
        middle: expect.objectContaining({ path: "/p/base.txt" }),
      }),
    );
  });

  it("does not compare a selected directory as a file", async () => {
    await getAction("diff.compareFiles")!.run({ ctx: { projectOpen: true }, arg: ["/p/left", "/p/b.txt"] });
    expect(mocks.openDiff).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Select two or three files to compare" }),
    );
  });

  it("uses the native folder picker for Compare With on a local directory", async () => {
    mocks.pick.mockResolvedValue("/p/right");
    await getAction("diff.compareWith")!.run({ ctx: {}, arg: { path: "/p/left", directory: true } });
    expect(mocks.pick).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
    expect(mocks.show).toHaveBeenCalledWith("/p/left", "/p/right");
    expect(mocks.openDiff).not.toHaveBeenCalled();
  });

  it("leaves file Compare With on the existing diff flow", async () => {
    mocks.pick.mockResolvedValue("/p/b.txt");
    await getAction("diff.compareWith")!.run({ ctx: {}, arg: "/p/a.txt" });
    expect(mocks.pick).toHaveBeenCalledWith(expect.objectContaining({ directory: false }));
    expect(mocks.openDiff).toHaveBeenCalledWith(expect.objectContaining({ path: "/p/b.txt" }));
    expect(mocks.show).not.toHaveBeenCalled();
  });
});
