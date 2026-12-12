import { expect, test } from "./fixtures";

test("a shorter wide-glyph label fits an aligned large Select", async ({ workbench: page }) => {
  const wide = "项目分支命名测试环境切换示例";
  await page.evaluate(async (label) => {
    const reactPath = "/e2e/reactModules.fixture.ts";
    const selectPath = "/src/ui/Select.tsx";
    const { createElement, createRoot } = await import(reactPath);
    const { Select } = await import(selectPath);
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:300px;top:80px;z-index:1000";
    document.body.append(host);
    const detail = "refs/heads/feature/heading";
    const options = Array.from({ length: 64 }, (_, i) => ({
      value: String(i),
      label: `iiiiiiiiiiiiiiiiiiii${i}`,
      detail,
    }));
    options.push({ value: "wide", label, detail });
    createRoot(host).render(
      createElement(Select, {
        "aria-label": "Select branch",
        alignDetails: true,
        searchable: true,
        value: "0",
        options,
        onChange: () => {},
      }),
    );
  }, wide);

  await page.getByRole("button", { name: "Select branch" }).click();
  const search = page.getByPlaceholder("Search…");
  await search.fill(wide);
  const label = page.getByRole("option").getByText(wide, { exact: true });
  await expect(label).toBeVisible();
  await expect.poll(() => label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
