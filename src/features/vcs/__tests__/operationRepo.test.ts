import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setContext } from "@/platform/context";
import { operationRepo } from "../actions";
import { useVcs } from "../store";

const ctx = vi.hoisted(() => ({ active: null as string | null }));
vi.mock("@/workbench/contributions", async (original) => ({
  ...(await original<typeof import("@/workbench/contributions")>()),
  maybeEditorService: () => ({ activePath: () => ctx.active }),
}));

const vcs = useVcs.getState();

beforeEach(() => {
  ctx.active = null;
  setContext("activeToolWindow", "");
  useVcs.setState({ root: "/ws", roots: ["/ws/a", "/ws/b"], repo: "/ws/b" });
});

afterEach(() => {
  setContext("activeToolWindow", "");
  useVcs.setState(vcs);
});

describe("operationRepo", () => {
  it("starts on the repository of the action's files (context menus)", () => {
    expect(operationRepo(["/ws/a/src/x.ts"])).toBe("/ws/a");
    expect(operationRepo("/ws/a")).toBe("/ws/a");
    expect(operationRepo({ repo: "/ws/a" })).toBe("/ws/a");
  });

  it("uses the active file when no explicit target is supplied", () => {
    ctx.active = "/ws/b/main.ts";
    expect(operationRepo(undefined)).toBe("/ws/b");
  });

  it("falls back to the selected repository", () => {
    useVcs.setState({ repo: "/ws/a" });
    expect(operationRepo(undefined)).toBe("/ws/a");
    expect(operationRepo(["/elsewhere/file"])).toBe("/ws/a");
  });
});
