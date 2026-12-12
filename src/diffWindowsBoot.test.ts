import type { ComponentType } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const steps = vi.hoisted(() => [] as Array<[string, () => unknown]>);

vi.mock("./windowBoot", () => ({
  activateList: (_window: string, list: Array<[string, () => unknown]>) => steps.push(...list),
}));
vi.mock("./platform/keymap", () => ({ installKeyboardDispatcher: () => {} }));

type Boot = (parent: string) => ComponentType;
let boots: Record<"diff" | "comparison", Boot>;

describe("windows showing diffs", () => {
  beforeAll(async () => {
    const [diff, comparison] = await Promise.all([import("./diffWindowBoot"), import("./comparisonWindowBoot")]);
    boots = {
      diff: diff.bootDiffWindow,
      comparison: comparison.bootComparisonWindow,
    };
  }, 60_000);
  beforeEach(() => void steps.splice(0));

  it.each(["diff", "comparison"] as const)("%s window starts Git without language services", (name) => {
    boots[name]("main");
    expect(steps.map(([id]) => id)).toContain("vcs");
    expect(steps.map(([id]) => id)).not.toContain("lsp");
  });
});
