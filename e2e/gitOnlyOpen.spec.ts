import { test, expect, openChangedFile } from "./fixtures";
test("opens modified file from Commit changes", async ({ workbench: page }) => {
  const editor = await openChangedFile(page, "build.gradle.kts");
  await expect(editor).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Diff", exact: true })).toBeVisible();
});

test("registers Git workflows without IDE or project-trust actions", async ({ workbench: page }) => {
  const ids = await page.evaluate(async () => {
    const actionsModule = "/src/platform/actions.ts";
    const { allActions } = await import(/* @vite-ignore */ actionsModule);
    return allActions().map((action: { id: string }) => action.id);
  });
  expect(ids).toContain("vcs.showDiff");
  for (const id of [
    "file.openFile",
    "file.newUntitled",
    "lightEdit.openProject",
    "project.trust",
    "run.start",
    "debug.start",
    "editor.rename",
    "search.everywhere",
  ])
    expect(ids).not.toContain(id);
});
