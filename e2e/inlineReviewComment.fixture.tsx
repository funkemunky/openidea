import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { NewCommentInlay } from "../src/features/github/diff/Inlays";
import { newCommentLocation } from "../src/features/github/diff/model";
import { requestNewComment } from "../src/features/github/diff/newComments";
import { lineInlays } from "../src/features/vcs/lineInlays";

export function openReviewComment(content: HTMLElement) {
  const view = EditorView.findFromDOM(content)!;
  const visibleLine = content.querySelector(".cm-line")!;
  const line = view.state.doc.lineAt(view.posAtDOM(visibleLine)).number;
  const { id } = requestNewComment(1, "build.gradle.kts", null, newCommentLocation("right", line, line));
  view.dispatch({
    effects: StateEffect.appendConfig.of(
      lineInlays([{ key: id, line: line - 1, content: <NewCommentInlay id={id} /> }]),
    ),
  });
}
