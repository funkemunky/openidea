import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { history } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { Settings } from "@/platform/ipc";
import { useProject } from "@/platform/project";
import { getAction, registerAction, type Action } from "@/platform/actions";
import { evaluateWhen, getContext, setContext } from "@/platform/context";
import {
  PRESETS,
  applyKeymapSettings,
  effectiveBindings,
  installKeyboardDispatcher,
  suspendKeyboardDispatch,
} from "@/platform/keymap";
import { setFocusedToolWindow } from "@/workbench/toolwindows/store";
import { registerVcsActions } from "@/features/vcs/actions";
import { viewerBase } from "@/features/vcs/cm";
import { registerEditorActions } from "./actions";
import { ipcBackend } from "./backend";
import { editorBaseKeymap } from "./cm/baseKeymap";
import { previewExtensions } from "./cm/preview";

const TEXT = "one();\ntwo();\n";

// The embedded preview uses the same extensions with an in-memory backend.
vi.mock("./backend", async (original) => {
  const module = await original<typeof import("./backend")>();
  const text = "one();\ntwo();\n";
  return { ...module, ipcBackend: module.createMemoryBackend({ "/p/todo.ts": text, "/p/find.ts": text }) };
});

const disposers: (() => void)[] = [];
const views: EditorView[] = [];
const showDiff = vi.fn();

beforeAll(() => {
  useProject.setState({ settings: { editor: {}, files: { autoSave: false } } as unknown as Settings });
  disposers.push(registerEditorActions({ gitOnly: true }), registerVcsActions());
  // Show Diff with its own `when` / `keyWhen`, recording whether ⌘D / Ctrl+D reached it.
  const diff = getAction("vcs.showDiff") as Action;
  registerAction({ ...diff, run: showDiff });
  disposers.push(installKeyboardDispatcher(window));
  setContext("vcsAvailable", true);
  setContext("projectOpen", true);
});
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  setContext("diffEditorFocus", false);
  setContext("popupOpen", false);
  setFocusedToolWindow(null);
  showDiff.mockClear();
});
afterAll(async () => {
  disposers.forEach((dispose) => dispose());
  applyKeymapSettings(undefined, undefined);
  useProject.setState({ settings: null });
});

/** The workbench as each kind of pane runs in it. */
const panes = {
  "embedded editable preview": async () => {
    setContext("textEditorActive", true);
    setContext("popupOpen", true);
    const extensions = await previewExtensions("/p/find.ts", useProject.getState().settings?.editor, ipcBackend, true);
    const view = new EditorView({
      state: EditorState.create({ doc: TEXT, extensions: [extensions, history(), keymap.of(editorBaseKeymap)] }),
      parent: document.body.appendChild(document.createElement("div")),
    });
    views.push(view);
    return view;
  },
  /** Editable side of a local change's diff in an editor tab, with the focus key DiffEditor publishes. */
  "diff, editable side": async () => {
    setContext("textEditorActive", false);
    const view = new EditorView({
      state: EditorState.create({ doc: TEXT, extensions: viewerBase({ readOnly: false, findBar: true }) }),
      parent: document.body.appendChild(document.createElement("div")),
    });
    views.push(view);
    setContext("diffEditorFocus", true);
    return view;
  },
};

const KEYS: Record<string, [key: string, code: string, keyCode: number]> = {
  Up: ["ArrowUp", "ArrowUp", 38],
  Down: ["ArrowDown", "ArrowDown", 40],
  Left: ["ArrowLeft", "ArrowLeft", 37],
  Right: ["ArrowRight", "ArrowRight", 39],
  Enter: ["Enter", "Enter", 13],
  Escape: ["Escape", "Escape", 27],
  Tab: ["Tab", "Tab", 9],
  Backspace: ["Backspace", "Backspace", 8],
  Delete: ["Delete", "Delete", 46],
  Home: ["Home", "Home", 36],
  End: ["End", "End", 35],
  PageUp: ["PageUp", "PageUp", 33],
  PageDown: ["PageDown", "PageDown", 34],
  Space: [" ", "Space", 32],
};
const PUNCTUATION: Record<string, string> = {
  "/": "Slash",
  "[": "BracketLeft",
  "]": "BracketRight",
  ",": "Comma",
  ".": "Period",
  ";": "Semicolon",
  "'": "Quote",
  "`": "Backquote",
  "\\": "Backslash",
  "-": "Minus",
  "=": "Equal",
};

/** The keydown of one keymap stroke (`Alt+Shift+Up`); null for strokes that are not one key. */
function keydown(stroke: string): KeyboardEvent | null {
  const parts = stroke.split("+");
  const name = parts.pop()!;
  const mods = new Set(parts);
  let key: string;
  let code: string;
  let keyCode = 0;
  if (KEYS[name]) [key, code, keyCode] = KEYS[name];
  else if (/^[A-Z]$/.test(name))
    [key, code, keyCode] = [mods.has("Shift") ? name : name.toLowerCase(), `Key${name}`, name.charCodeAt(0)];
  else if (/^\d$/.test(name)) [key, code, keyCode] = [name, `Digit${name}`, name.charCodeAt(0)];
  else if (/^F\d{1,2}$/.test(name)) [key, code, keyCode] = [name, name, 111 + Number(name.slice(1))];
  else if (PUNCTUATION[name]) [key, code] = [name, PUNCTUATION[name]];
  else return null;
  const event = new KeyboardEvent("keydown", {
    key,
    code,
    altKey: mods.has("Alt"),
    ctrlKey: mods.has("Ctrl"),
    metaKey: mods.has("Meta"),
    shiftKey: mods.has("Shift"),
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  Object.defineProperty(event, "keyCode", { value: keyCode });
  return event;
}

/** Presses `stroke` with the caret at the start of line 2, as a user would; returns the text after. */
function press(view: EditorView, stroke: string): string {
  act(() => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: TEXT },
      selection: { anchor: TEXT.indexOf("two") },
    });
    view.focus();
  });
  act(() => void view.contentDOM.dispatchEvent(keydown(stroke)!));
  return view.state.doc.toString();
}

describe("IDE keys in a preview or diff pane (IntelliJ IDEA keymaps)", () => {
  // Extend Selection is handled by the workbench on macOS. On Windows, the removed Previous
  // Method action leaves Alt+Up to CodeMirror. Move Line Up and Duplicate Line use the view.
  it.each([
    ["intellij-macos", "Alt+Up", "Alt+Shift+Up", "Meta+D"],
    ["intellij-windows", "Alt+Up", "Alt+Shift+Up", "Ctrl+D"],
  ])(
    "%s: run the IDE's action, or nothing, never CodeMirror's own",
    async (preset, needsEditor, moveLineUp, duplicateLine) => {
      applyKeymapSettings(preset, undefined);
      const results: Record<string, unknown> = {};
      for (const [name, open] of Object.entries(panes)) {
        // oxlint-disable-next-line no-await-in-loop -- one pane at a time: each sets its own focus context
        const view = await open();
        results[name] = {
          [needsEditor]: press(view, needsEditor),
          [moveLineUp]: press(view, moveLineUp),
          [duplicateLine]: press(view, duplicateLine),
          "Show Diff": showDiff.mock.calls.length,
        };
        afterEachPane();
      }
      const expected = {
        [needsEditor]: preset === "intellij-windows" ? "two();\none();\n" : "one();\ntwo();\n",
        [moveLineUp]: "two();\none();\n",
        [duplicateLine]: "one();\ntwo();\ntwo();\n",
        "Show Diff": 0,
      };
      expect(results).toEqual(Object.fromEntries(Object.keys(panes).map((name) => [name, expected])));
    },
  );
});

describe("CodeMirror's keymap in a preview, in every keymap preset", () => {
  /** Keys the preset gives to an action that runs in a focused file editor. */
  function editorActionKeys(): string[] {
    const editor = {
      ...getContext(),
      editorTextFocus: true,
      editorFocus: true,
      textEditorActive: true,
      toolWindowFocus: false,
      popupOpen: false,
    };
    const keys = new Set<string>();
    for (const [stroke, id] of effectiveBindings()) {
      const action = getAction(id);
      if (!action || !keydown(stroke) || stroke.includes(" ")) continue;
      if (evaluateWhen(action.when, editor) && evaluateWhen(action.keyWhen, editor)) keys.add(stroke);
    }
    return [...keys];
  }

  it.each(Object.keys(PRESETS))("%s: never edits the text with its own command on such a key", async (preset) => {
    applyKeymapSettings(preset, undefined);
    const view = await panes["embedded editable preview"]();
    const edited: string[] = [];
    // CodeMirror alone: the IDE's own actions for these keys are covered above.
    const resume = suspendKeyboardDispatch();
    try {
      for (const stroke of editorActionKeys()) {
        if (press(view, stroke) !== TEXT) edited.push(stroke);
      }
    } finally {
      resume();
    }
    expect(edited).toEqual([]);
    // Keys no IDE action takes keep editing as before.
    expect(press(view, "Backspace")).toBe("one();two();\n");
    expect(press(view, "Enter")).toBe("one();\n\ntwo();\n");
  });
});

describe("Undo Selection (⌘U / Ctrl+U) where no editor action takes the key", () => {
  /** Types at the start of the text, then presses `stroke`; returns the text after. */
  function typeThenPress(view: EditorView, stroke: string): string {
    act(() => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: TEXT },
        annotations: Transaction.addToHistory.of(false),
      });
      view.focus();
      view.dispatch({ changes: { from: 0, insert: "x" }, selection: { anchor: 1 }, userEvent: "input.type" });
    });
    act(() => void view.contentDOM.dispatchEvent(keydown(stroke)!));
    return view.state.doc.toString();
  }

  // NetBeans binds nothing to Ctrl+U (in jsdom CodeMirror reads Mod as Ctrl).
  it("still undoes the typing in a file editor and in a preview", async () => {
    applyKeymapSettings("netbeans-windows", undefined);
    // The file editor's own keymap and history, as `cm/setup.ts` builds them.
    const file = new EditorView({
      state: EditorState.create({ doc: TEXT, extensions: [history(), keymap.of(editorBaseKeymap)] }),
      parent: document.body.appendChild(document.createElement("div")),
    });
    views.push(file);
    const preview = await panes["embedded editable preview"]();
    expect({ "file editor": typeThenPress(file, "Ctrl+U"), preview: typeThenPress(preview, "Ctrl+U") }).toEqual({
      "file editor": TEXT,
      preview: TEXT,
    });
  });
});

function afterEachPane() {
  setContext("diffEditorFocus", false);
  setContext("popupOpen", false);
  setFocusedToolWindow(null);
  showDiff.mockClear();
}
