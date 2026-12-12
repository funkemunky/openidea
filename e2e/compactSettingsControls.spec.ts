import { expect, test } from "./fixtures";

for (const [id, selector] of [
  ["general", "[class*='radios'] label"],
  ["notifications", "[role='listbox'] [role='option'] > [class*='notificationGroupLabel']"],
  ["keymap", "[class*='presetLabel']"],
  ["vcs.issueNavigation", "[class*='pageBody'] button:not([aria-label])"],
] as const) {
  test(`${id} keeps compact labels inside their controls`, async ({ workbench: page }) => {
    await page.keyboard.press("Meta+,");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.evaluate(async (id) => {
      const localePath = "/src/platform/i18n.ts";
      await (await import(/* @vite-ignore */ localePath)).setLocale("zh");
      const stagingPath = "/src/features/settings/model/staging.ts";
      (await import(/* @vite-ignore */ stagingPath)).selectPage(id);
    }, id);
    const labels = dialog.locator(selector);
    await expect(labels.first()).toBeVisible();
    for (const width of [1000, 640, 520]) {
      await page.setViewportSize({ width, height: 760 });
      const fits = await labels.evaluateAll((labels) =>
        labels.every((label) => {
          const box = label.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(label);
          const lines = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
          return (
            lines.every((r) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.height <= 24) &&
            Math.max(...lines.map((r) => r.bottom)) - Math.min(...lines.map((r) => r.top)) <= 24
          );
        }),
      );
      expect(fits).toBe(true);
    }
  });
}
