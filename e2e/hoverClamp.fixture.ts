import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { openideaTheme } from "../src/editor/core/cm/theme";
import { inlineBlameTheme } from "../src/features/vcs/inlineBlame";

export function mountBlameTooltip() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;z-index:99999;background:white";
  document.body.append(host);
  const view = new EditorView({
    state: EditorState.create({ doc: "x", extensions: [openideaTheme, EditorView.baseTheme(inlineBlameTheme)] }),
    parent: host,
  });
  const tip = document.createElement("div");
  tip.className = "cm-tooltip cm-tooltip-hover";
  tip.style.cssText = "position:absolute;top:10px;left:10px;height:200px";
  const section = document.createElement("div");
  section.className = "cm-tooltip-section cm-vcs-inline-blame-tooltip";
  section.textContent = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
  tip.append(section);
  view.dom.append(tip);
  return { tip, section };
}
