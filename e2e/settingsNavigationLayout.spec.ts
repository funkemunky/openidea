import { expect, test } from "./fixtures";

test("Settings aligns search results with their parent pages and honors smaller tree indents", async ({
  workbench: page,
}) => {
  await page.keyboard.press("Meta+,");
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const search = dialog.getByRole("textbox", { name: "Search settings" });
  const tree = dialog.getByRole("tree", { name: "Settings pages" });
  await search.fill("Log");

  const editor = tree.getByRole("treeitem", { name: "Version Control", exact: true });
  const defaults = tree.getByRole("treeitem", { name: "Log", exact: true });
  await expect(defaults).toHaveAttribute("aria-selected", "true");
  await expect(defaults.locator("mark")).toHaveText(["Log"]);

  const insets = () =>
    Promise.all(
      [editor, defaults].map((row) =>
        row.locator(":scope > span:last-child").evaluate((label) => {
          const left = label.closest('[role="tree"]')!.getBoundingClientRect().left;
          return Math.round(label.getBoundingClientRect().left - left);
        }),
      ),
    );
  // WebStorm 2026.3 draws the labels at 30/46/62: the 16px chevron (Tree.expandedIcon) and 16px per level.
  await expect.poll(insets).toEqual([30, 46]);
  await page.setViewportSize({ width: 580, height: 720 });
  await expect.poll(insets).toEqual([30, 46]);
  await page.evaluate(() => document.documentElement.style.setProperty("--tree-indent", "12px"));
  await expect.poll(insets).toEqual([30, 42]);

  await search.press("ArrowUp");
  await expect(defaults).toHaveAttribute("aria-selected", "false");
  await expect(tree.getByRole("treeitem", { selected: true })).toHaveCount(1);
  await expect(search).toBeFocused();
});
