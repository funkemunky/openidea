import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { registerActions } from "@/platform/actions";
import { EmptyEditor } from "./EditorArea";

let dispose = () => {};
afterEach(() => dispose());

describe("empty repository view", () => {
  it("offers the available Git views and runs their actions", () => {
    const opened: string[] = [];
    dispose = registerActions([
      {
        id: "toolwindow.commit",
        title: "Commit",
        category: "Git",
        run: () => {
          opened.push("commit");
        },
      },
      {
        id: "toolwindow.git",
        title: "Git",
        category: "Git",
        run: () => {
          opened.push("git");
        },
      },
    ]);
    render(<EmptyEditor />);
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    fireEvent.click(screen.getByRole("button", { name: "Git" }));
    expect(opened).toEqual(["commit", "git"]);
    expect(screen.queryByText("Drop files here to open them")).toBeNull();
  });
});
