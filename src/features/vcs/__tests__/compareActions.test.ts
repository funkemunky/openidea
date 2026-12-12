import { afterEach, describe, expect, it, vi } from "vitest";
import { getAction, isActionEnabled } from "@/platform/actions";
import { provideEditorService, type EditorService } from "@/workbench/contributions";
import { registerVcsActions } from "../actions";

const mocks = vi.hoisted(() => ({ compare: vi.fn() }));
vi.mock("../comparePaths", () => ({ comparePathsWithRevision: mocks.compare, showDirectoryWorkingDiff: vi.fn() }));
afterEach(() => vi.clearAllMocks());

describe("compare action context", () => {
  it("uses explicit Git folder selections", async () => {
    const unregister = registerVcsActions();
    try {
      const action = getAction("vcs.compareWithBranch")!;
      expect(isActionEnabled(action, { vcsAvailable: true, projectViewFocus: true })).toBe(true);
      await action.run({ arg: ["/workspace/client", "/workspace/server"], ctx: { vcsAvailable: true } });
      expect(mocks.compare).toHaveBeenCalledWith(["/workspace/client", "/workspace/server"]);
      await action.run({ arg: { path: "/workspace/client/a.ts" }, ctx: { vcsAvailable: true } });
      expect(mocks.compare).toHaveBeenLastCalledWith(["/workspace/client/a.ts"]);
    } finally {
      unregister();
    }
  });

  it("compares the active editor file without an explicit selection", async () => {
    const unregister = registerVcsActions();
    provideEditorService({ activePath: () => "/workspace/server/b.ts" } as unknown as EditorService);
    try {
      await getAction("vcs.compareWithBranch")!.run({ arg: undefined, ctx: { vcsAvailable: true } });
      expect(mocks.compare).toHaveBeenCalledWith(["/workspace/server/b.ts"]);
    } finally {
      provideEditorService(undefined as unknown as EditorService);
      unregister();
    }
  });
});
