import type { Page } from "@playwright/test";
import { expect, openChangedFile, test } from "./fixtures";

// Regression tests for #7270 (spacer must never extend scrollWidth on right-edge overscroll or
// fractional scrollLeft) and #6624 / #6865 (spacer must still hold scrollLeft when a line-end hint
// temporarily disappears).

async function openLongFile(page: Page, text: string) {
  const path = "/dev/acme-api/LongLine.ts";
  await page.evaluate(
    async ({ path, text }) => {
      const backend = "/src/editor/core/backend.ts";
      (await import(/* @vite-ignore */ backend)).docBackend().files.set(path, text);
    },
    { path, text },
  );
  const scroller = (await openChangedFile(page, "LongLine.ts")).locator(".cm-scroller");
  await expect(scroller).toBeVisible();
  return scroller;
}

test("right-edge elastic overscroll does not grow scrollWidth (#7270)", async ({ workbench: page }) => {
  const scroller = await openLongFile(page, `${"x".repeat(300)}\n`);
  await expect(scroller.locator(".cm-content")).toContainText("xxxxxxxxxx");

  const result = await scroller.evaluate((el) => {
    const startWidth = el.scrollWidth;
    const cw = el.clientWidth;
    const widths: number[] = [];
    for (let i = 0; i < 5; i++) {
      const overscrolled = el.scrollWidth - cw + 20;
      Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => overscrolled, set: () => {} });
      el.dispatchEvent(new Event("scroll"));
      widths.push(el.scrollWidth);
    }
    delete (el as unknown as Record<string, unknown>).scrollLeft;
    return { startWidth, cw, widths };
  });

  expect(result.startWidth).toBeGreaterThan(result.cw);
  expect(result.widths).toEqual(Array(5).fill(result.startWidth));
});

test("fractional scrollLeft at the right edge does not ratchet scrollWidth (#7270)", async ({ workbench: page }) => {
  const scroller = await openLongFile(page, `${"x".repeat(300)}\n`);
  await expect(scroller.locator(".cm-content")).toContainText("xxxxxxxxxx");

  const result = await scroller.evaluate((el) => {
    const startWidth = el.scrollWidth;
    const cw = el.clientWidth;
    const widths: number[] = [];
    for (let i = 0; i < 5; i++) {
      const fractional = el.scrollWidth - cw + 0.5;
      Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => fractional, set: () => {} });
      el.dispatchEvent(new Event("scroll"));
      widths.push(el.scrollWidth);
    }
    delete (el as unknown as Record<string, unknown>).scrollLeft;
    return { startWidth, widths };
  });

  expect(result.widths).toEqual(Array(5).fill(result.startWidth));
});
