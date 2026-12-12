/** Show Diff targets the file selected in Commit changes. */
import { expect, stubDesktop, test } from "./fixtures";

const ROOT = "/dev/acme-api";

test("Show Diff opens the selected Commit change", async ({ workbench: page }) => {
  await stubDesktop(page);
  await page.evaluate(async (root) => {
    const changes = ["build.gradle.kts", "README.md"].map((relPath) => ({
      path: `${root}/${relPath}`,
      relPath,
      staged: null,
      unstaged: "modified",
      renamedFrom: null,
    }));
    const h = window.__ipc.handlers;
    h.vcs_roots = () => [{ root, head: "main", headCommit: "1111111" }];
    h.vcs_branch_info = () => ({ head: "main", headCommit: "1111111", operation: null });
    h.vcs_status = () => changes;
    h.vcs_file_at = () => "";
    h.vcs_compare_scope = () => ({ repositories: [root], skippedPaths: [], singleFile: true });
    const store = "/src/features/vcs/store.ts";
    const { useVcs, refreshNow } = await import(/* @vite-ignore */ store);
    useVcs.setState({ available: true, root, repo: root, branchesLoaded: false, stashesLoaded: false });
    await refreshNow();
  }, ROOT);

  const changes = page.getByRole("tree", { name: "Changes", exact: true });
  await changes.getByText("README.md", { exact: true }).click({ button: "right" });
  await page
    .getByRole("menuitem", { name: /^Show Diff/ })
    .first()
    .click();
  await expect(page.getByRole("tab", { name: "README.md (HEAD ↔ Your version)" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "build.gradle.kts (HEAD ↔ Your version)" })).toHaveCount(0);
});
