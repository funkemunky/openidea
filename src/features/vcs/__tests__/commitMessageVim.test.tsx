/** The commit message field on an editor: focus and commit shortcuts. */
import { act, fireEvent, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { CommitMessageField, type CommitRunner } from "../CommitView";
import { useCommit } from "../commitStore";
import { useVcs } from "../store";

const runnerOf = (): CommitRunner & { run: (push: boolean) => Promise<void> } => ({
  emptyError: false,
  clearEmptyError: vi.fn(),
  canCommit: true,
  run: vi.fn(async () => {}),
});

const contentOf = () => {
  const el = document.querySelector<HTMLElement>('[aria-label="Commit message"]');
  if (!el) throw new Error("message field not rendered");
  return el;
};

const viewOf = (): EditorView => {
  const view = EditorView.findFromDOM(contentOf());
  if (!view) throw new Error("message field is not an editor");
  return view;
};

describe("Commit message field on an editor (#7024)", () => {
  beforeEach(() => {
    localStorage.clear();
    useVcs.setState({ available: true, root: "/p", repo: "/p", roots: ["/p"], status: [] });
    useCommit.setState({ message: "", amend: false, amendPreview: null, author: "" });
  });

  it("is an editor textbox with the field's name and placeholder", () => {
    render(<CommitMessageField runner={runnerOf()} />);
    expect(contentOf().getAttribute("role")).toBe("textbox");
    expect(contentOf().getAttribute("placeholder")).toBeNull();
    expect(document.querySelector(".cm-placeholder")?.textContent).toBe("Commit Message");
  });

  it("with Vim mode off, Esc leaves the field for the editor, as before", () => {
    const runner = runnerOf();
    render(<CommitMessageField runner={runner} />);
    const view = viewOf();
    act(() => view.focus());
    expect(document.activeElement).toBe(view.contentDOM);
    fireEvent.keyDown(view.contentDOM, { key: "Escape" });
    expect(document.activeElement).not.toBe(view.contentDOM);
  });

  it("Meta+Enter commits from the field", () => {
    const runner = runnerOf();
    render(<CommitMessageField runner={runner} />);
    const view = viewOf();
    act(() => view.focus());
    fireEvent.keyDown(view.contentDOM, { key: "Enter", metaKey: true });
    expect(runner.run).toHaveBeenCalledWith(false);
  });
});
