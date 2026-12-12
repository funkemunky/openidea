import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { Settings } from "@/platform/ipc";

const settingsSet = vi.fn();
const settingsGet = vi.fn();
const settingsGetGlobal = vi.fn();

vi.mock("@/platform/ipc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/platform/ipc")>();
  return {
    ...real,
    isTauri: () => true,
    commands: {
      ...real.commands,
      settingsSet: (...a: unknown[]) => settingsSet(...a),
      settingsGet: () => settingsGet(),
      settingsGetGlobal: () => settingsGetGlobal(),
    },
  };
});

vi.mock("@/platform/clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/clipboard")>()),
  writeClipboardText: vi.fn(async () => {}),
}));

import { executeAction } from "@/platform/actions";
import { writeClipboardText } from "@/platform/clipboard";
import { useProject } from "@/platform/project";
import { ContextMenuHost, hideContextMenu } from "@/ui";
import { DEFAULT_SETTINGS, setAt } from "../model/schema";
import { closeSettings, selectPage, useSettingsDialog } from "../model/staging";
import { SettingsDialog } from "../dialog/SettingsDialog";
import { activate } from "..";
import { copySettingsPath } from "../actions";
import { MessagesHost } from "@/workbench/messages";

let current: Settings;
let dispose: () => void = () => {};

beforeEach(() => {
  vi.mocked(writeClipboardText).mockClear();
  current = structuredClone(DEFAULT_SETTINGS) as Settings;
  settingsSet.mockReset().mockImplementation(async (_scope: string, key: string, json: string) => {
    current = setAt(current, key, JSON.parse(json));
    return { status: "ok", data: current };
  });
  settingsGet.mockReset().mockImplementation(async () => current);
  settingsGetGlobal.mockReset().mockImplementation(async () => current);
  useProject.setState({ settings: current, project: null });
  dispose = activate();
});

afterEach(() => {
  act(() => closeSettings());
  act(hideContextMenu);
  dispose();
});

async function openDialog(page = "vcs.git") {
  render(
    <>
      <SettingsDialog />
      <MessagesHost />
    </>,
  );
  await act(async () => executeAction("file.settings", page));
  return screen.getByRole("dialog", { name: "Settings" });
}

describe("Git settings dialog", () => {
  it("stages a Git option and saves it on Apply", async () => {
    const dialog = await openDialog();
    const option = await within(dialog).findByRole("checkbox", { name: "Enable staging area" });
    fireEvent.click(option);
    expect(settingsSet).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Apply" })));
    expect(settingsSet).toHaveBeenCalledWith("global", "vcs.git.stagingArea", expect.any(String));
    expect(within(dialog).getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("discards a staged Git option on Cancel", async () => {
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "Enable staging area" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(settingsSet).not.toHaveBeenCalled();
    expect(useSettingsDialog.getState().open).toBe(false);
  });

  it("searches Git options and highlights the matching text", async () => {
    const dialog = await openDialog("appearance");
    fireEvent.change(within(dialog).getByLabelText("Search settings"), { target: { value: "staging area" } });
    expect(await within(dialog).findByRole("checkbox", { name: "Enable staging area" })).toBeInTheDocument();
    expect(dialog.querySelector("mark")).not.toBeNull();
  });

  it("clears search on Escape before closing", async () => {
    const dialog = await openDialog();
    const search = within(dialog).getByLabelText("Search settings");
    fireEvent.change(search, { target: { value: "staging" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(useSettingsDialog.getState().open).toBe(true);
  });

  it("copies the Git settings page path", async () => {
    await openDialog();
    expect(await copySettingsPath()).toBe(true);
    expect(writeClipboardText).toHaveBeenCalledWith("Settings | Version Control | Git");
  });

  it("offers the copy-path action in the page tree", async () => {
    const dialog = await openDialog();
    render(<ContextMenuHost />);
    fireEvent.contextMenu(within(dialog).getByRole("treeitem", { name: /^Git$/ }), { button: 2 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy Settings Path" }));
    await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("Settings | Version Control | Git"));
  });

  it("navigates back and forward between settings pages", async () => {
    await openDialog("appearance");
    act(() => selectPage("vcs.git"));
    await act(async () => executeAction("navigate.back"));
    expect(useSettingsDialog.getState().pageId).toBe("appearance");
    await act(async () => executeAction("navigate.forward"));
    expect(useSettingsDialog.getState().pageId).toBe("vcs.git");
  });
});
