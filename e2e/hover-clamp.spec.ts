import { expect, test } from "@playwright/test";

/** Near the window edge CodeMirror caps a hover tooltip's height (#2910). */
test("Git blame content scrolls inside a height-capped tooltip", async ({ page }) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const fixture = "/e2e/hoverClamp.fixture.ts";
    const { mountBlameTooltip } = await import(fixture);
    const { tip, section: sec } = mountBlameTooltip();
    const t = tip.getBoundingClientRect(),
      s = sec.getBoundingClientRect();
    return {
      tip: Math.round(t.height),
      secBottom: Math.round(s.bottom),
      tipBottom: Math.round(t.bottom),
      scrolls: sec.scrollHeight > sec.clientHeight,
    };
  });
  expect(r.secBottom).toBeLessThanOrEqual(r.tipBottom);
  expect(r.scrolls).toBe(true);
});
