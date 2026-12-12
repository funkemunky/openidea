import { describe, expect, it } from "vitest";
import { getAction } from "@/platform/actions";
import { registerEditorActions } from "./actions";

describe("Git editor actions", () => {
  it("keeps merge editing, find and tab navigation while excluding IDE actions", () => {
    const dispose = registerEditorActions({ gitOnly: true });
    try {
      for (const id of ["file.save", "code.pasteAsPlainText", "editor.left", "editor.nextTab", "find.inFile"])
        expect(getAction(id), id).toBeDefined();
      for (const id of [
        "code.commentLine",
        "editor.highlightingLevel",
        "editor.toggleCodeVision",
        "navigate.navigationBar",
        "vim.jumpBack",
      ])
        expect(getAction(id), id).toBeUndefined();
    } finally {
      dispose();
    }
  });
});
