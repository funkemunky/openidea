/**
 * Closing a project returns to the Welcome screen, and a recent project opens from there into the
 * workbench. The backend's project handling is stubbed at the IPC layer; `crates/ide-host/tests`
 * covers opening and closing real projects.
 */
import { expect, ipcCalls, stubDesktop, test } from "./fixtures";

const BILLING = "/dev/billing";

test("Close Project shows the Welcome screen; a recent project opens from it directly", async ({ workbench: page }) => {
  await stubDesktop(page);
  await page.evaluate((root) => {
    const entry = (name: string, kind: string) => ({
      name,
      path: `${root}/${name}`,
      kind,
      size: 0,
      mtimeMs: null,
      ignored: false,
      excluded: false,
    });
    const h = window.__ipc.handlers;
    h.close_project = () => null;
    h.app_info = () => ({ version: "1.0.0", platform: "macos", configDir: "/Users/dev/.openidea", wayland: false });
    h.recent_projects = () => [
      { path: root, name: "billing", openedAtMs: Date.now() - 3_600_000, branch: "main" },
      { path: "/dev/acme-api", name: "acme-api", openedAtMs: Date.now(), branch: "main" },
    ];
    h.open_project = (args) => ({
      trusted: false,
      root: args.path,
      name: String(args.path).split("/").pop(),
      isGit: false,
      settings: {},
    });
    h.fs_read_dir = (args) =>
      args.path === root ? [entry("src", "dir"), entry("package.json", "file"), entry("README.md", "file")] : [];
  }, BILLING);

  await page.evaluate(async () => {
    const actions = "/src/platform/actions.ts";
    await (await import(/* @vite-ignore */ actions)).executeAction("file.closeProject");
  });

  const projects = page.getByRole("region", { name: "Projects" });
  await expect(projects.getByRole("option", { name: /^billing/ })).toBeVisible();
  expect(await ipcCalls(page, "close_project")).toHaveLength(1);

  await projects.getByRole("option", { name: /^billing/ }).click();
  await expect(page.getByRole("dialog", { name: "Trust and Open Project?" })).toHaveCount(0);
  await expect.poll(() => ipcCalls(page, "open_project")).toEqual([{ path: BILLING }]);
  await expect(page.locator("header").first().getByRole("button", { name: "billing" })).toBeVisible();
});
