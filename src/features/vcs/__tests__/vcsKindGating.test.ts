import { describe, expect, it } from "vitest";
import { getAction, isActionVisible } from "@/platform/actions";
import { setContext } from "@/platform/context";
import { resolveMenuItems } from "@/ui/Menu";
import { gitMenuItems, vcsMenuLabel } from "@/workbench/contributions";
import { registerVcsActions } from "../actions";
import { actionRows } from "../branches";
import { registerHistoryActions } from "../historyActions";
import { registerLogPaneActions } from "../logPaneActions";

const GIT = { vcsAvailable: true, vcsKind: "git", vcsAnyGit: true };

function withActions(run: () => void) {
  const off = [registerVcsActions(), registerHistoryActions(), registerLogPaneActions()];
  try {
    run();
  } finally {
    off.forEach((dispose) => dispose());
    setContext("vcsKind", "git");
    setContext("vcsAnyGit", true);
  }
}

describe("Git actions", () => {
  it("registers Git actions without Subversion actions", () => {
    withActions(() => {
      for (const id of ["vcs.commit", "vcs.push", "vcs.pull", "vcs.merge", "vcs.newTag", "vcs.syncSubmodules"]) {
        expect(isActionVisible(getAction(id)!, GIT), id).toBe(true);
      }
      for (const id of ["svn.merge", "svn.cleanup", "svn.updateFiles", "svn.lock", "svn.properties"]) {
        expect(getAction(id), id).toBeUndefined();
      }
    });
  });

  it("builds the shared submenu and the branch popup for the root's system", () => {
    withActions(() => {
      const labels = () =>
        resolveMenuItems(gitMenuItems({ paths: ["/wc/a.txt"], file: true, ignore: true }))
          .filter((item) => item.kind === "item")
          .map((item) => item.label);
      const popup = () =>
        actionRows(
          [
            { id: "vcs.update", label: "Update Project…", icon: "git-pull", group: "sync" },
            { id: "vcs.push", label: "Push…", icon: "git-push", group: "sync" },
            { id: "vcs.newWorktree", label: "New Worktree…", icon: "folder", group: "branch" },
            { id: "vcs.newBranch", label: "New Branch…", icon: "plus", group: "branch" },
          ],
          () => null,
          false,
        ).flatMap((row) => (row.type === "action" ? [row.action.id] : []));

      setContext("vcsAvailable", true);
      expect(vcsMenuLabel()).toBe("Git");
      expect(labels()).toEqual(expect.arrayContaining(["Push…", "Stash Changes…", "Annotate with Git Blame"]));
      expect(labels()).not.toContain("Cleanup");
      expect(popup()).toEqual(["vcs.update", "vcs.push", "vcs.newWorktree", "vcs.newBranch"]);
    });
  });
});
