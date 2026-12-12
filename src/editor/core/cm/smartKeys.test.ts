import { afterEach, describe, expect, it } from "vitest";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { indentService, indentUnit, StreamLanguage } from "@codemirror/language";
import { closeBrackets, insertBracket } from "@codemirror/autocomplete";
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { kotlin } from "@codemirror/legacy-modes/mode/clike";
import { python } from "@codemirror/legacy-modes/mode/python";
import { rust } from "@codemirror/legacy-modes/mode/rust";
import { go } from "@codemirror/legacy-modes/mode/go";
import {
  autoIndentBackspace,
  skipClosingBracket,
  enterInStringLiteral,
  insertTab,
  smartBackspace,
  smartBackspaceApplies,
  tabOut,
  tabOutOfScope,
} from "./smartKeys";

import { interpolationParser } from "./interpolation";

/** One unit (2) deeper after a (non-blank) line ending in `{`, one less on a line starting with `}`. */
const braces = indentService.of((cx, pos) => {
  let prev = cx.lineAt(pos, -1);
  do {
    if (prev.from === 0) return 0;
    prev = cx.lineAt(prev.from - 1, -1);
  } while (!prev.text.trim());
  const base = /^ */.exec(prev.text)![0].length;
  const own = cx.state.doc.lineAt(pos).text;
  return Math.max(0, base + (prev.text.trimEnd().endsWith("{") ? 2 : 0) - (/^\s*}/.test(own) ? 2 : 0));
});

const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach((v) => v.destroy()));

/** `|` marks carets, `[`/`]` a selection. */
function make(text: string, extensions: Extension = [], unit = "  ") {
  const ranges: ReturnType<typeof EditorSelection.cursor>[] = [];
  let doc = "";
  let anchor = -1;
  for (const ch of text) {
    if (ch === "|") ranges.push(EditorSelection.cursor(doc.length));
    else if (ch === "[") anchor = doc.length;
    else if (ch === "]") ranges.push(EditorSelection.range(anchor, doc.length));
    else doc += ch;
  }
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.create(ranges.length ? ranges : [EditorSelection.cursor(0)]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        EditorState.tabSize.of(4),
        indentUnit.of(unit),
        extensions,
      ],
    }),
    parent: document.body,
  });
  views.push(view);
  return view;
}

function show(view: EditorView): string {
  const { doc, selection } = view.state;
  let out = doc.toString();
  for (const r of [...selection.ranges].sort((a, b) => b.from - a.from))
    out = r.empty
      ? out.slice(0, r.head) + "|" + out.slice(r.head)
      : out.slice(0, r.from) + "[" + out.slice(r.from, r.to) + "]" + out.slice(r.to);
  return out;
}

describe("Enter in a string literal", () => {
  const enter = (text: string, language: string, ext: Extension) => {
    const v = make(text, ext, "    ");
    const handled = enterInStringLiteral(language)(v);
    return handled ? show(v) : null;
  };

  it("splits a Java string into two joined with +, keeping the value", () => {
    expect(enter('class A {\n    String t = "hello|world";\n}', "java", java())).toBe(
      'class A {\n    String t = "hello" +\n            "|world";\n}',
    );
  });

  it("uses the literal's own quote in JavaScript", () => {
    expect(enter("const t = 'ab|cd';", "javascript", javascript())).toBe("const t = 'ab' +\n    '|cd';");
  });

  it("leaves text blocks, escapes, other languages and positions outside the literal alone", () => {
    expect(enter('String t = """\n  a|b\n  """;', "java", java())).toBeNull();
    expect(enter('String t = "a\\|nb";', "java", java())).toBeNull();
    expect(enter('String t = |"ab";', "java", java())).toBeNull();
    expect(enter('t = "a|b"', "python", [])).toBeNull();
    expect(enter("char c = 'a|';", "java", java())).toBeNull();
  });

  it("splits a string of a language without a Lezer string node, and not a multi-line one", () => {
    const kt = StreamLanguage.define(interpolationParser(kotlin, "Kotlin"));
    expect(enter('fun f() {\n    val t = "hello|world"\n}', "kotlin", kt)).toBe(
      'fun f() {\n    val t = "hello" +\n            "|world"\n}',
    );
    expect(enter('val t = """\n  a|b\n  """', "kotlin", kt)).toBeNull();
  });

  it("breaks a Rust or Go string without copying the line's indentation into the value (#9214)", () => {
    const rs = StreamLanguage.define(rust);
    expect(enter('fn main() {\n    let s = "|";\n}', "rust", rs)).toBe('fn main() {\n    let s = "\n|";\n}');
    expect(enter('fn main() {\n    let s = "ab|cd";\n}', "rust", rs)).toBe('fn main() {\n    let s = "ab\n|cd";\n}');
    // After a line continuation the next line's leading whitespace is dropped: indenting is fine.
    expect(enter('    let s = "ab\\|";', "rust", rs)).toBeNull();
    expect(enter("    s := `ab|cd`", "go", StreamLanguage.define(go))).toBe("    s := `ab\n|cd`");
  });

  it("indents as usual in triple-quoted strings and outside string literals", () => {
    const py = StreamLanguage.define(python);
    expect(enter('def f():\n    """Doc|"""', "python", py)).toBeNull();
    expect(enter("fn main() {|}", "rust", StreamLanguage.define(rust))).toBeNull();
    expect(enter('let s = |"ab";', "rust", StreamLanguage.define(rust))).toBeNull();
  });

  it("splits after an escaped backslash", () => {
    expect(enter('String t = "a\\\\|b";', "java", java())).toBe('String t = "a\\\\" +\n        "|b";');
  });
});

describe("tab", () => {
  it("inserts whitespace up to the next indent stop at each caret", () => {
    const v = make("ab|c\n|x");
    insertTab(v);
    expect(show(v)).toBe("ab  |c\n  |x");
  });

  it("counts wide characters as two columns towards the indent stop", () => {
    const v = make("a张|x\n张|y");
    insertTab(v);
    expect(show(v)).toBe("a张 |x\n张  |y");
  });

  it("inserts a tab character when the code style uses tabs", () => {
    const v = make("a|b", [], "\t");
    insertTab(v);
    expect(show(v)).toBe("a\t|b");
  });

  it("indents the lines of a selection", () => {
    const v = make("[a\nb]");
    insertTab(v);
    expect(v.state.doc.toString()).toBe("  a\n  b");
  });

  it("replaces a whitespace-only selection like a caret", () => {
    const v = make("a[  ]b");
    insertTab(v);
    expect(show(v)).toBe("a |b");
  });
});

describe("smart backspace", () => {
  it("applies in 'proper indent' mode except in indentation-based languages", () => {
    expect(smartBackspaceApplies("autoindent", "java")).toBe(true);
    expect(smartBackspaceApplies("autoindent", "python")).toBe(false);
    expect(smartBackspaceApplies("autoindent", "gdscript")).toBe(false);
    expect(smartBackspaceApplies("nearest", "java")).toBe(false);
  });

  it("goes back to the proper indent from deeper whitespace", () => {
    const v = make("f {\n        |x\n}", braces);
    smartBackspace(v);
    expect(show(v)).toBe("f {\n  |x\n}");
  });

  it("joins with the line above at the proper indent", () => {
    const v = make("f {\n  a\n  |b\n}", braces);
    smartBackspace(v);
    expect(show(v)).toBe("f {\n  a |b\n}");
  });

  it("moves text up over a blank line at its proper indent", () => {
    const v = make("f {\n  a\n\n  |b\n}", braces);
    smartBackspace(v);
    expect(show(v)).toBe("f {\n  a\n  |b\n}");
  });

  it("joins an empty line without leaving a space", () => {
    const v = make("f {\n  a\n  |\n}", braces);
    smartBackspace(v);
    expect(show(v)).toBe("f {\n  a|\n}");
  });

  it("leaves Backspace after text to the default", () => {
    const v = make("f {\n  a|b\n}", braces);
    expect(autoIndentBackspace(v.state, v.state.selection.main.head)).toBeNull();
    expect(smartBackspace(v)).toBe(false);
  });
});

describe("tab out of pairs", () => {
  const ext = [closeBrackets(), tabOut];
  const type = (v: EditorView, ch: string) => {
    const tr = insertBracket(v.state, ch);
    if (tr) v.dispatch(tr);
    else v.dispatch(v.state.update(v.state.replaceSelection(ch), { userEvent: "input.type" }));
  };

  it("steps over a closing bracket the editor inserted", () => {
    const v = make("f|", ext);
    type(v, "(");
    type(v, "x");
    expect(show(v)).toBe("f(x|)");
    expect(insertTab(v)).toBe(true);
    expect(show(v)).toBe("f(x)|");
    // Once out, Tab inserts whitespace again.
    insertTab(v);
    expect(show(v)).toBe("f(x)  |");
  });

  it("ignores closers the user typed", () => {
    const v = make("f(x|)", ext);
    expect(tabOutOfScope(v)).toBe(false);
  });

  it("keeps the pair through edits elsewhere while the caret is inside, else forgets it", () => {
    const v = make("a f|", ext);
    type(v, "(");
    v.dispatch({ changes: { from: 0, to: 1, insert: "bb" } });
    expect(show(v)).toBe("bb f(|)");
    v.dispatch({ selection: { anchor: 0 } });
    v.dispatch({ changes: { from: 0, insert: "c" }, selection: { anchor: 6 } });
    expect(tabOutOfScope(v)).toBe(false);
  });
});

describe("typing over a closing bracket", () => {
  const typed = (support: Extension, text: string, ch: string) => {
    const v = make(text, [support, skipClosingBracket]);
    const r = v.state.selection.main;
    const insert = () => v.state.update(v.state.replaceSelection(ch), { userEvent: "input.type" });
    if (!v.state.facet(EditorView.inputHandler).some((h) => h(v, r.from, r.to, ch, insert))) v.dispatch(insert());
    return show(v);
  };
  const py = StreamLanguage.define(python);

  it("steps over a bracket that already closes a pair, typed or not", () => {
    expect(typed(java(), "int v = (1 + 2|);", ")")).toBe("int v = (1 + 2)|;");
    expect(typed(java(), "var a = new int() {1, 2|};", "}")).toBe("var a = new int() {1, 2}|;");
    expect(typed(py, "value = f(1, 2|)", ")")).toBe("value = f(1, 2)|");
    expect(typed(java(), "foo(\n  a\n|);", ")")).toBe("foo(\n  a\n)|;");
  });

  it("inserts the bracket where the line still lacks one", () => {
    expect(typed(java(), "f(g(x|);", ")")).toBe("f(g(x)|);");
    expect(typed(java(), "x = |)", ")")).toBe("x = )|)");
  });
});
