import { expect, test } from "./fixtures";

test.use({ hasTouch: true, isMobile: true, viewport: { width: 1180, height: 820 } });

test("a touch screen shows repository controls at tablet size", async ({ workbench: page }) => {
  await expect(page.locator("html")).toHaveAttribute("data-form-factor", "tablet");
  await expect(page.locator("html")).toHaveAttribute("data-touch", "");
  await expect(page.getByRole("region", { name: "Commit", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Git", exact: true }).first()).toBeVisible();
});
