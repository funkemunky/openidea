import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const openLog = vi.hoisted(() => vi.fn());

vi.mock("@/workbench/contributions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workbench/contributions")>()),
  maybeEditorService: () => ({ activePath: () => "/repo/active.ts" }),
  toolWindowService: () => ({ show: () => undefined }),
}));
vi.mock("../logStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../logStore")>()),
  openLogTab: openLog,
}));

import { executeAction } from "@/platform/actions";
import { clearContext, setContext } from "@/platform/context";
import { registerVcsActions } from "../actions";

let unregister: () => void;
beforeEach(() => {
  openLog.mockClear();
  setContext("vcsAvailable", true);
  setContext("projectViewFocus", false);
  setContext("editorFocus", false);
  unregister = registerVcsActions();
});

afterEach(() => {
  unregister();
  for (const key of ["vcsAvailable", "projectViewFocus", "editorFocus"]) clearContext(key);
});

describe("Show History for File", () => {
  it("uses an explicit path", async () => {
    await executeAction("vcs.showHistory", ["/repo/file.ts"]);
    expect(openLog).toHaveBeenCalledWith("history", "/repo/file.ts");
  });

  it("falls back to the active file without an explicit path", async () => {
    await executeAction("vcs.showHistory");
    expect(openLog).toHaveBeenCalledWith("history", "/repo/active.ts");
  });
});
