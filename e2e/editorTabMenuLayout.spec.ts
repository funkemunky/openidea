import { expect, openChangedFile, test } from "./fixtures";

test("file tab actions are grouped around the tab the menu was opened from", async ({ workbench: page }) => {
  for (const name of ["build.gradle.kts", "settings.gradle.kts", "README.md"]) {
    await openChangedFile(page, name);
    const tab = page.getByRole("tab", { name });
    await tab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin Tab", exact: true }).click();
    await tab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Unpin Tab", exact: true }).click();
  }

  await page.setViewportSize({ width: 720, height: 480 });
  const tabs = page.getByRole("tablist", { name: "Editor tabs" });
  const target = tabs.getByRole("tab", { name: /settings\.gradle\.kts/ });
  const active = tabs.getByRole("tab", { name: /README\.md/ });
  const menu = page.getByRole("menu", { name: "Context menu" });
  await target.click({ button: "right" });
  await expect(menu).toBeVisible();
  await expect(target).toHaveAttribute("aria-selected", "false");
  await expect(active).toHaveAttribute("aria-selected", "true");

  const groups = await menu.locator('[role="separator"], [role="menuitem"]').evaluateAll((elements) => {
    const groups: string[][] = [[]];
    for (const element of elements) {
      if (element.getAttribute("role") === "separator") groups.push([]);
      else groups.at(-1)!.push(element.querySelector('[class*="_label_"]')!.textContent!);
    }
    return groups;
  });
  expect(groups.slice(0, 5)).toEqual([
    [
      "Close",
      "Close Other Tabs",
      "Close All Tabs",
      "Close Unmodified Tabs",
      "Close Tabs to the Left",
      "Close Tabs to the Right",
    ],
    ["File Color"],
    ["Copy Path/Reference…"],
    ["Split Right", "Split and Move Right", "Split Down", "Split and Move Down"],
    ["Pin Tab", "Configure Editor Tabs…"],
  ]);
  await expect(menu.locator("xpath=ancestor::*[@data-popup][1]")).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("menuitem", { name: "Close Tabs to the Left" })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Close Tabs to the Right" })).toBeEnabled();
  await expect(menu.getByText("Copy Path/Reference…", { exact: true })).toHaveCSS("font-size", "13px");

  await menu.getByRole("menuitem", { name: "Split and Move Right" }).click();
  await expect(menu).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first().getByRole("tab", { name: /settings\.gradle\.kts/ })).toHaveCount(0);
  await expect(tabs.last().getByRole("tab", { name: /settings\.gradle\.kts/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  await tabs
    .last()
    .getByRole("tab", { name: /settings\.gradle\.kts/ })
    .click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Move to Opposite Group" })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Close Other Tabs" })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Pin Tab", exact: true }).click();
  await tabs
    .last()
    .getByRole("tab", { name: /settings\.gradle\.kts.*Pinned/ })
    .click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Unpin Tab", exact: true })).toBeEnabled();
  await expect(menu.getByRole("menuitem", { name: "Close All but Pinned" })).toBeEnabled();
});
