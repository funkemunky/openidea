import { describe, expect, it } from "vitest";
import { builtinSpec, optionLabels } from "./registry";

describe("Git manager settings", () => {
  it("keeps Git and appearance pages while excluding IDE-specific pages", () => {
    expect(builtinSpec("vcs.git")).toBeDefined();
    expect(builtinSpec("vcs.commit")).toBeDefined();
    expect(builtinSpec("appearance")).toBeDefined();
    for (const id of ["vcs.svn", "languages.java", "build.gradle", "tools.terminal", "remoteDevelopment"]) {
      expect(builtinSpec(id), id).toBeUndefined();
    }
  });

  it("does not expose removed IDE settings in retained pages", () => {
    const general = builtinSpec("general");
    expect(general?.sections?.map((section) => section.title)).toEqual(["Project", "Caches"]);
    expect(builtinSpec("notifications")?.sections?.map((section) => section.title)).not.toContain("Terminal");
    const commit = builtinSpec("vcs.commit");
    expect(commit?.sections?.map((section) => section.title)).not.toContain("Commit Checks");
    expect(commit?.sections?.map((section) => section.title)).not.toContain("Commit Message Generation");
    const git = builtinSpec("vcs.git");
    expect(git?.master).toBeUndefined();
    expect(optionLabels("vcs.git")).not.toContain("Show inline blame for the current line");
    expect(optionLabels("vcs.git")).not.toContain("Show branch and incoming/outgoing commits in the Project view");
  });
});
