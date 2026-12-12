import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { FileStatus } from "@/bindings";

vi.mock("@/ui", async (original) => ({
  ...(await original<typeof import("@/ui")>()),
  Icon: ({ name }: { name: string }) => <span data-testid={`icon-${name}`} />,
}));

vi.mock("../DiffEditor", () => ({ DiffEditor: () => <div /> }));

import { useProject } from "@/platform/project";
import { useProjectRoots } from "@/platform/projectRoots";
import { ChangesTree } from "../CommitView";
import { useCommit } from "../commitStore";
import { useVcs } from "../store";

const ROOT = "/p";

const statusFile = (
  relPath: string,
  unstaged: FileStatus["unstaged"] = "modified",
  staged: FileStatus["staged"] = null,
  renamedFrom: string | null = null,
): FileStatus => ({
  path: `${ROOT}/${relPath}`,
  relPath,
  staged,
  unstaged,
  renamedFrom,
});

function iconOf(label: string): string | null {
  return screen.getByText(label).previousElementSibling?.getAttribute("data-testid") ?? null;
}

describe("Commit changes tree file icons", () => {
  beforeEach(() => {
    localStorage.clear();
    useProject.setState({
      project: { name: "p", root: ROOT, trusted: true, isGit: true, settings: {} } as never,
      settings: {} as never,
    });
    useProjectRoots.setState({
      root: ROOT,
      detected: [
        { path: "src/test/java", kind: "test", detectedFrom: "pom.xml" },
        { path: "src/main/resources", kind: "resources", detectedFrom: "pom.xml" },
      ],
      attached: [],
    });
    useCommit.setState({
      groupByDir: false,
      groupByStaging: false,
      groupByRepo: false,
      showUnversionedSeparately: true,
    });
    useVcs.setState({
      root: ROOT,
      repo: ROOT,
      roots: [ROOT],
      heads: {},
      status: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows file icons for changed and deleted files", () => {
    useVcs.setState({ status: [statusFile("Order.java"), statusFile("Removed.java", "deleted")] });
    render(<ChangesTree mode="commit" />);
    expect(iconOf("Order.java")).toBe("icon-file-java");
    expect(iconOf("Removed.java")).toBe("icon-file-java");
  });
});
