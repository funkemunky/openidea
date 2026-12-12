import { expect, openChangedFile, test } from "./fixtures";

test("rapid text drags paint the latest selection and keep the endpoint on release", async ({ workbench: page }) => {
  await page.evaluate(() =>
    localStorage.setItem("openidea.vcs.diffOptions", JSON.stringify({ mode: "split", collapse: false })),
  );
  await openChangedFile(page, "build.gradle.kts");
  const result = await page.evaluate(async () => {
    const view = (
      document.querySelector(".cm-editor.cm-merge-b .cm-content") as unknown as {
        cmTile: { view: import("@codemirror/view").EditorView };
      }
    ).cmTile.view;
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    const mouse = (type: string, offset: number) => {
      const rect = view.coordsAtPos(offset)!;
      view.contentDOM.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          detail: 1,
          clientX: rect.left + 0.1,
          clientY: (rect.top + rect.bottom) / 2,
          buttons: type === "mouseup" ? 0 : 1,
        }),
      );
    };
    mouse("mousedown", 5);
    const heads = new Set<number>();
    for (const offset of [6, 7, 8, 9]) {
      mouse("mousemove", offset);
      heads.add(view.state.selection.main.head);
    }
    await new Promise(requestAnimationFrame);
    const painted = view.state.selection.main.head;
    mouse("mousemove", 4);
    mouse("mousemove", 2);
    mouse("mouseup", 2);
    const { anchor, head } = view.state.selection.main;
    await new Promise(requestAnimationFrame);
    return { updates: heads.size, painted, anchor, head, settled: view.state.selection.main.head };
  });
  expect(result).toEqual({ updates: 1, painted: 9, anchor: 5, head: 2, settled: 2 });
});
