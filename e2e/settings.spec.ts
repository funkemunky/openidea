import { expect, stubDesktop, test } from "./fixtures";

test("⌘, opens Settings with the page tree; Escape closes", async ({ workbench: page }) => {
  await page.keyboard.press("Meta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  const item = (name: string) => dialog.getByRole("treeitem", { name, exact: true });
  for (const name of ["Appearance & Behavior", "Keymap", "Version Control"]) {
    await expect(item(name)).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("Directory Mappings keeps the controls and headers visible while scrolling repositories", async ({
  workbench: page,
}) => {
  await page.setViewportSize({ width: 760, height: 550 });
  await stubDesktop(page);
  await page.evaluate(() => {
    const parent = "/dev/acme-api/integrations/finance-and-order-reconciliation";
    window.__ipc.handlers.vcs_detected_roots = () =>
      Array.from({ length: 32 }, (_, i) =>
        `${parent}/ledger-adapter-${String(i + 1).padStart(2, "0")}`.replaceAll("/", "\\"),
      );
    window.__ipc.handlers["plugin:dialog|open"] = () => `${parent}/billing-audit-adapter`;
  });
  await page.keyboard.press("Meta+,");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("textbox", { name: "Search settings" }).fill("Directory Mappings");
  await settings.getByRole("treeitem", { name: "Directory Mappings", exact: true }).click();
  const table = settings.getByRole("table", { name: "Directory mappings", exact: true });
  await expect(table.getByRole("row")).toHaveCount(33);
  const header = table.getByRole("columnheader", { name: "Directory", exact: true });
  const vcsHeader = table.getByRole("columnheader", { name: "VCS", exact: true });
  const toolbar = settings.getByRole("toolbar", { name: "Directory mappings actions" });
  const directoryBox = (await header.boundingBox())!;
  expect(directoryBox.width).toBeGreaterThan(2 * (await vcsHeader.boundingBox())!.width);

  const viewport = table.locator("xpath=..");
  await expect.poll(() => viewport.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
  expect(await viewport.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await viewport.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(toolbar.getByRole("button", { name: "Add", exact: true })).toBeInViewport({ ratio: 1 });
  expect(Math.abs((await header.boundingBox())!.y - directoryBox.y)).toBeLessThan(1);

  const repo = table.getByRole("row").filter({ hasText: "ledger-adapter-32" });
  const name = repo.getByText("ledger-adapter-32", { exact: true });
  await expect(name).toBeInViewport({ ratio: 1 });
  expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const vcs = repo.getByRole("button", {
    name: "VCS of integrations/finance-and-order-reconciliation/ledger-adapter-32",
    exact: true,
  });
  await name.click();
  const remove = toolbar.getByRole("button", { name: "Remove", exact: true });
  await expect(remove).toBeEnabled();
  await remove.click();
  const unregistered = table.getByRole("rowgroup", { name: "Unregistered roots" });
  await expect(unregistered.getByRole("row").last()).toContainText("ledger-adapter-32");
  await expect(repo).toHaveAttribute("aria-selected", "true");
  await expect(repo.getByRole("cell", { name: "Git", exact: true })).toBeVisible();
  await expect(remove).toBeDisabled();

  const add = toolbar.getByRole("button", { name: "Add", exact: true });
  await add.click();
  await expect(vcs).toHaveText("Git");
  await expect(unregistered).toHaveCount(0);
  await expect(table.getByText("billing-audit-adapter", { exact: true })).toHaveCount(0);

  const ledger = (n: number) => table.getByText(`ledger-adapter-${n}`, { exact: true });
  const selectedNames = () => table.locator("tr[aria-selected=true] td:first-child").allTextContents();
  await ledger(29).click();
  await ledger(31).click({ modifiers: ["Meta"] });
  expect(await selectedNames()).toEqual([
    "integrations/finance-and-order-reconciliation/ledger-adapter-29",
    "integrations/finance-and-order-reconciliation/ledger-adapter-31",
  ]);
  await ledger(29).click();
  await ledger(31).click({ modifiers: ["Shift"] });
  await expect(table.locator("tr[aria-selected=true]")).toHaveCount(3);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await remove.click();
  await expect(unregistered.getByRole("row")).toHaveCount(4);
  await expect(unregistered.locator("tr[aria-selected=true]")).toHaveCount(3);
  await expect(unregistered.getByText("ledger-adapter-29", { exact: true })).toBeVisible();
  await expect(unregistered.getByText("ledger-adapter-30", { exact: true })).toBeVisible();
  await expect(unregistered.getByText("ledger-adapter-31", { exact: true })).toBeVisible();
  await ledger(32).click({ modifiers: ["Meta"] });
  await expect(remove).toBeDisabled();
  await expect(add).toBeDisabled();
  await ledger(32).click({ modifiers: ["Meta"] });
  await add.click();
  await expect(unregistered).toHaveCount(0);
  await expect(table.locator("tr[aria-selected=true]")).toHaveCount(3);

  await add.click();
  const added = table.getByRole("row").filter({ hasText: "billing-audit-adapter" });
  await expect(added.getByText("billing-audit-adapter", { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(added).toHaveAttribute("aria-selected", "true");
  await remove.click();
  await expect(added).toHaveCount(0);

  await settings.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(settings).toBeHidden();
});
