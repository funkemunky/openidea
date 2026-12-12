import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executeAction, getAction } from "@/platform/actions";
import { setContext } from "@/platform/context";

const mocks = vi.hoisted(() => ({ reveal: vi.fn(), open: vi.fn(), notify: vi.fn() }));
vi.mock("@/platform/fileManager", () => ({
  fileManagerName: () => "Finder",
  revealInFileManagerLabel: () => "Reveal in Finder",
  revealInFileManager: mocks.reveal,
  openWithSystemApp: mocks.open,
}));
vi.mock("@/workbench/contributions", async (original) => ({
  ...(await original<typeof import("@/workbench/contributions")>()),
  notifications: () => ({ notify: mocks.notify }),
}));
import { registerFileActions } from "../fileActions";

let dispose: () => void;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.reveal.mockResolvedValue(true);
  mocks.open.mockResolvedValue(true);
  setContext("projectOpen", true);
  dispose = registerFileActions();
});
afterEach(() => {
  dispose();
  setContext("projectOpen", false);
});

it("reveals an ignored file through the registered action", async () => {
  expect(getAction("project.revealInFinder")).toBeDefined();
  await executeAction("project.revealInFinder", "/repo/ignored.log");
  expect(mocks.reveal).toHaveBeenCalledWith(["/repo/ignored.log"]);
});

it("opens selected files in order and stops on a failure", async () => {
  mocks.open.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await executeAction("project.openWithAssociatedApp", ["/repo/a", "/repo/b", "/repo/c"]);
  expect(mocks.open.mock.calls.map(([path]) => path)).toEqual(["/repo/a", "/repo/b"]);
  expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error" }));
});

it("reports a failed reveal", async () => {
  mocks.reveal.mockRejectedValue(new Error("unavailable"));
  await executeAction("project.revealInFinder", "/repo/a");
  expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ level: "error", body: "Error: unavailable" }));
});
