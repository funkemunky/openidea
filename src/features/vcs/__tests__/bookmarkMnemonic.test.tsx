import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { BookmarkMnemonicOverlay } from "../BookmarkMnemonic";
import { useBookmarkPopups, useBookmarks } from "@/features/vcs/bookmarks/store";

const target = { path: "git-commit:/repo/abc", line: 0, text: "First commit" };

afterEach(() => {
  useBookmarkPopups.setState({ chooser: null });
  useBookmarks.setState({ items: [] });
});

describe("commit bookmark mnemonic chooser", () => {
  it("assigns a typed mnemonic and description, taking it from another bookmark", () => {
    useBookmarks.setState({ items: [{ path: "other", line: 0, text: "Other", created: 1, mnemonic: "A" }] });
    useBookmarkPopups.setState({ chooser: target });
    render(<BookmarkMnemonicOverlay />);
    fireEvent.change(screen.getByRole("textbox", { name: "Bookmark description" }), { target: { value: "Review" } });
    fireEvent.keyDown(screen.getByRole("button", { name: "A" }), { key: "a" });
    expect(useBookmarks.getState().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...target, mnemonic: "A", description: "Review" }),
        expect.objectContaining({ path: "other" }),
      ]),
    );
    expect(useBookmarks.getState().items.find((item) => item.path === "other")?.mnemonic).toBeUndefined();
    expect(useBookmarkPopups.getState().chooser).toBeNull();
  });

  it("closes without changing bookmarks on Escape", () => {
    useBookmarkPopups.setState({ chooser: target });
    render(<BookmarkMnemonicOverlay />);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Add Mnemonic Bookmark" }), { key: "Escape" });
    expect(useBookmarkPopups.getState().chooser).toBeNull();
    expect(useBookmarks.getState().items).toEqual([]);
  });
});
