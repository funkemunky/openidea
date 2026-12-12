import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const readDir = vi.hoisted(() =>
  vi.fn(async () => [
    { name: "src", path: "/repo/src", kind: "dir" },
    { name: ".git", path: "/repo/.git", kind: "dir" },
  ]),
);
vi.mock("@/platform/ipc", async (original) => {
  const actual = await original<typeof import("@/platform/ipc")>();
  return { ...actual, commands: { ...actual.commands, fsReadDir: readDir }, call: async (result: unknown) => result };
});

import { chooseLogPaths } from "../PathFilterDialog";
import { VcsDialogHost } from "../dialogs";

it("lists repository paths without the Git metadata directory", async () => {
  render(<VcsDialogHost />);
  let result!: Promise<string[] | null>;
  act(() => {
    result = chooseLogPaths(["/repo"], []);
  });
  const tree = screen.getByRole("tree", { name: "Files and folders" });
  fireEvent.mouseDown(tree.querySelector("[data-tree-toggle]")!, { button: 0 });
  expect(await screen.findByText("src")).toBeVisible();
  expect(readDir).toHaveBeenCalledWith("/repo");
  expect(screen.queryByText(".git")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await result).toBeNull();
});
