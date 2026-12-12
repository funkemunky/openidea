import { expect, openChangedFile, test } from "./fixtures";

test("editor tab menu offers Compare With…", async ({ workbench: page }) => {
  await openChangedFile(page, "README.md");
  await page
    .getByRole("tablist", { name: "Editor tabs" })
    .getByRole("tab", { name: "README.md" })
    .click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Compare With…/ })).toBeVisible();
  await page.keyboard.press("Escape");
});
