import { expect, openChangedFile, test } from "./fixtures";

test("Move Caret to Text Start/End moves the caret and extends the selection", async ({ workbench: page }) => {
  await page.evaluate(() =>
    localStorage.setItem("openidea.vcs.diffOptions", JSON.stringify({ mode: "split", collapse: false })),
  );
  const editor = await openChangedFile(page, "build.gradle.kts");
  await editor.locator(".cm-content").focus();
  const state = async () =>
    page.evaluate(async () => {
      const view = (
        document.querySelector(".cm-editor.cm-merge-b .cm-content") as unknown as {
          cmTile: { view: import("@codemirror/view").EditorView };
        }
      ).cmTile.view;
      const s = view.state;
      return { docLength: s.doc.length, head: s.selection.main.head, anchor: s.selection.main.anchor };
    });
  const run = (key: string) => page.keyboard.press(key);
  const before = await state();
  expect(before).not.toBeNull();

  await run("Meta+ArrowDown");
  expect((await state())!.head).toBe(before!.docLength);
  await run("Meta+ArrowUp");
  expect((await state())!.head).toBe(0);
  await run("Meta+Shift+ArrowDown");
  const extended = (await state())!;
  expect(extended.head).toBe(extended.docLength);
  expect(extended.anchor).toBe(0);
  await run("Meta+Shift+ArrowUp");
  expect(await state()).toMatchObject({ anchor: 0, head: 0 });
});
