/**
 * Interaction scenarios. Each returns flat metrics (lower is better); budgets in
 * `budgets.json` are keyed `<scenario>.<metric>`.
 */
import { type Harness, type Metrics, type Scenario } from "./lib/harness.ts";
import { frameSummary, keySummary, totalBlockingTime } from "./lib/stats.ts";

async function runActionOnKey(h: Harness, id: string) {
  await h.page.evaluate((id) => {
    const probe = (window as never as { __openideaPerf: { runAction(id: string): Promise<boolean> } }).__openideaPerf;
    addEventListener("keydown", () => void probe.runAction(id), { capture: true, once: true });
  }, id);
  await h.page.keyboard.press("Pause");
}

/**
 * Git Log with 20,000 commits on branching lanes, loaded page by page as the
 * backend does (150 ms a page, like `git log`): showing it, walking the
 * selection with the arrow keys (the details pane follows) and wheel-scrolling
 * through several pages.
 */
const gitLog: Scenario = {
  id: "gitLog",
  title: "Show, navigate and scroll a 20k-commit Git Log",
  async run(h) {
    await h.page.evaluate(() =>
      (
        window as never as { __openideaPerf: { fakeGitLog(n: number, latencyMs?: number): void } }
      ).__openideaPerf.fakeGitLog(20_000, 150),
    );
    const showMs = await h.measure(
      () => runActionOnKey(h, "vcs.showLog"),
      '[role="listbox"][aria-label="Commits"]',
      "order flow step 0",
    );
    const refresh = await h.refreshMs();
    const list = h.page.getByRole("listbox", { name: "Commits" });
    await list.getByRole("option").first().click();
    const keyLat = await h.pressMeasured(Array(40).fill("ArrowDown"), 50);
    const box = (await list.boundingBox())!;
    await h.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const t0 = await h.now();
    await h.inPage((p) => p.startFrames());
    // Far enough to load several more pages on the way.
    for (let i = 0; i < 160; i++) {
      // oxlint-disable-next-line no-await-in-loop -- wheel notches must scroll in order to load several Git Log pages
      await h.page.mouse.wheel(0, i < 120 ? 600 : -600);
      // oxlint-disable-next-line no-await-in-loop -- 16 ms between wheel notches is part of the measured frame pacing
      await h.page.waitForTimeout(16);
    }
    await h.page.waitForTimeout(200);
    const frames = await h.inPage((p) => p.stopFrames());
    return {
      showMs,
      ...frameSummary(frames, refresh),
      tbtMs: totalBlockingTime(await h.longTasksSince(t0)),
      ...keySummary(keyLat, refresh, "arrowKey"),
    };
  },
};

/** Scrollbar-sized jumps across a loaded graph, rather than incremental wheel scrolling. */
const gitLogScrollbar: Scenario = {
  id: "gitLogScrollbar",
  title: "Drag through a loaded 6k-commit Git Log",
  async run(h) {
    await h.page.evaluate(async () => {
      const probe = (
        window as never as {
          __openideaPerf: {
            fakeGitLog(n: number): void;
            runAction(id: string): Promise<boolean>;
          };
        }
      ).__openideaPerf;
      probe.fakeGitLog(6000);
      await probe.runAction("vcs.showLog");
    });
    const list = h.page.getByRole("listbox", { name: "Commits" });
    await list.waitFor();
    await list.evaluate(async (element) => {
      for (let i = 0; i < 300 && element.scrollHeight < 6000 * 26; i++) {
        element.scrollTop = element.scrollHeight;
        // oxlint-disable-next-line no-await-in-loop -- each scroll to the bottom waits a frame for the fake log to load more rows
        await new Promise(requestAnimationFrame);
      }
      if (element.scrollHeight < 6000 * 26) throw new Error("Git Log did not finish loading");
      element.scrollTop = 0;
    });
    await h.page.waitForTimeout(200);
    const refresh = await h.refreshMs();
    const t0 = await h.now();
    await h.inPage((p) => p.startFrames());
    await list.evaluate(async (element) => {
      const max = element.scrollHeight - element.clientHeight;
      for (let i = 0; i < 180; i++) {
        element.scrollTop = ((i < 90 ? i : 180 - i) / 90) * max;
        // oxlint-disable-next-line no-await-in-loop -- scrollbar drag advances one position per frame
        await new Promise(requestAnimationFrame);
      }
    });
    const frames = await h.inPage((p) => p.stopFrames());
    return {
      ...frameSummary(frames, refresh),
      tbtMs: totalBlockingTime(await h.longTasksSince(t0)),
    };
  },
};

/**
 * Dragging the splitters with Commit and the Git Log
 * open: every pointer move resizes the islands, so each frame relays them out.
 */
const resizePanels: Scenario = {
  id: "resizePanels",
  title: "Drag the tool window splitters",
  async run(h) {
    await h.page.evaluate(() =>
      (window as never as { __openideaPerf: { fakeGitLog(n: number): void } }).__openideaPerf.fakeGitLog(2_000),
    );
    await h.page.evaluate(() =>
      (window as never as { __openideaPerf: { runAction(id: string): Promise<boolean> } }).__openideaPerf.runAction(
        "vcs.showLog",
      ),
    );
    // Set-up, not measured: the splitters are dragged once the log is shown.
    await h.inPage((p) => p.waitShown('[role="listbox"][aria-label="Commits"]', "order flow step 0", 10_000));
    const refresh = await h.refreshMs();
    const drag = async (name: string, dx: number, dy: number) => {
      const box = (await h.page.getByRole("separator", { name }).boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await h.page.mouse.move(x, y);
      await h.page.mouse.down();
      await h.inPage((p) => p.startFrames());
      // Out and back twice, one pointer move a frame.
      for (let i = 0; i < 120; i++) {
        const t = Math.sin((i / 60) * Math.PI);
        // oxlint-disable-next-line no-await-in-loop -- pointer moves follow the drag path one frame at a time
        await h.page.mouse.move(x + dx * t, y + dy * t);
        // oxlint-disable-next-line no-await-in-loop -- 16 ms between pointer moves is part of the measured drag pacing
        await h.page.waitForTimeout(16);
      }
      await h.page.mouse.up();
      await h.page.waitForTimeout(200);
      return frameSummary(await h.inPage((p) => p.stopFrames()), refresh);
    };
    const t0 = await h.now();
    const side = await drag("Resize left tool window", 300, 0);
    const bottom = await drag("Resize bottom tool window", 0, -250);
    return {
      ...side,
      tbtMs: totalBlockingTime(await h.longTasksSince(t0)),
      bottomFrameP95Ms: bottom.frameP95Ms,
      bottomDroppedFramesPct: bottom.droppedFramesPct,
    };
  },
};

/** Cold load: navigation → Commit window painted. */
const startup: Scenario = {
  id: "startup",
  title: "Load the workbench",
  blank: true,
  async run(h) {
    const readyMs = await h.load();
    const paints = await h.page.evaluate(() =>
      Object.fromEntries(performance.getEntriesByType("paint").map((e) => [e.name, e.startTime])),
    );
    await h.gc();
    const nodes = (await h.counters()).Nodes ?? NaN;
    return {
      readyMs,
      fcpMs: paints["first-contentful-paint"] ?? NaN,
      tbtMs: totalBlockingTime(await h.longTasksSince(0)),
      heapMb: await h.heapMb(),
      domNodes: nodes,
    };
  },
};

const TOOL_WINDOWS: Array<[string, string]> = [
  ["toolwindow.commit", "Commit"],
  ["toolwindow.git", "Git"],
];

/** Showing tool windows by shortcut (first show loads and mounts the view). */
const toolWindows: Scenario = {
  id: "toolWindows",
  title: "Show tool windows",
  async run(h) {
    const m: Metrics = {};
    const all: number[] = [];
    for (const [action, title] of TOOL_WINDOWS) {
      const section = h.page.locator(`section[aria-label="${title}"]`);
      // oxlint-disable-next-line no-await-in-loop -- reset each window before measuring it
      if (await section.isVisible()) await h.pressAction(action);
      // Until the view's content is laid out (lazily loaded views render nothing at first).
      // oxlint-disable-next-line no-await-in-loop -- tool windows are shown and measured one at a time in the shared page
      const ms = await h.measure(
        () => h.pressAction(action),
        `section[aria-label="${title}"] [data-toolwindow-body] > *`,
      );
      m[`${title.toLowerCase()}Ms`] = ms;
      all.push(ms);
      // oxlint-disable-next-line no-await-in-loop -- hide this window before showing the next one
      await h.pressAction(action);
      // oxlint-disable-next-line no-await-in-loop -- wait for the hide before the next measurement starts
      await h.page.locator(`section[aria-label="${title}"]`).waitFor({ state: "hidden" });
    }
    return { maxMs: Math.max(...all), ...m };
  },
};

const COMBINED_FILES = Number(process.env.OPENIDEA_PERF_COMBINED_FILES ?? 500);
/** Farthest the wheel pass scrolls before turning back: about 100 files of 40 lines. */
const COMBINED_WHEEL_PX = 100_000;

/**
 * Opens an all-in-one diff of `COMBINED_FILES` files from a key press, then scrolls down and back
 * up, for at most 60 s each way. `wheel`: 120 px per 16 ms of wall time (a fast wheel; the
 * compositor keeps scrolling through a slow frame), down to the end or `COMBINED_WHEEL_PX`.
 * `stress`: a viewport (or 1/300 of the whole height, if more) a frame, down to the end.
 * `blankFrames`: frames whose viewport centre shows neither a diff nor a file header.
 * `slowFrameMs` / `slowTimePct`: time in frames over 33 ms, and its share of the scroll time:
 * shares of frame counts mislead when one side renders far fewer, longer frames.
 */
async function combinedDiffScroll(h: Harness, mode: "wheel" | "stress") {
  // Opened from a key press, the measured input (no default shortcut opens it).
  await h.page.evaluate((n) => {
    const w = window as never as {
      __openideaPerf: { openCombinedDiff(n: number): Promise<{ first: string; last: string }> };
      __combinedPaths?: Promise<{ first: string; last: string }>;
    };
    addEventListener("keydown", () => (w.__combinedPaths = w.__openideaPerf.openCombinedDiff(n)), {
      capture: true,
      once: true,
    });
  }, COMBINED_FILES);
  const openMs = await h.measure(
    () => h.page.keyboard.press("Pause"),
    "[data-combined-scroll] .cm-content",
    null,
    30_000,
  );
  const paths = await h.page.evaluate(
    () => (window as never as { __combinedPaths: Promise<{ first: string; last: string }> }).__combinedPaths,
  );
  await h.page.waitForTimeout(500);
  const refresh = await h.refreshMs();
  const t0 = await h.now();
  await h.inPage((p) => p.startFrames());
  const pass = await h.page.locator("[data-combined-scroll]").evaluate(
    async (el, { first, last, wheel, maxPx }) => {
      const editors = () => el.querySelectorAll(".cm-editor").length;
      const box = el.getBoundingClientRect();
      const blank = () => {
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !hit?.closest(".cm-editor, [data-combined-block] > :first-child");
      };
      const shown = (path: string) => !!el.querySelector(`[data-combined-block="${CSS.escape(path)}"]`);
      const step = () => Math.max(el.clientHeight, Math.ceil((el.scrollHeight - el.clientHeight) / 300));
      let peakEditors = editors();
      let blankFrames = 0;
      let frames = 0;
      let reachedEnd = false;
      const walk = async (down: boolean) => {
        const started = performance.now();
        const from = el.scrollTop;
        // The end only once the view has stayed there for 30 frames: blocks loading near the bottom
        // still grow the view, so a first touch of the bottom isn't the end of the whole change.
        let settled = 0;
        while (performance.now() - started < 60_000) {
          const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && shown(last);
          settled = down && atEnd ? settled + 1 : 0;
          if (settled >= 30) reachedEnd = true;
          if (down ? reachedEnd || (wheel && el.scrollTop - from >= maxPx) : el.scrollTop <= 0 && shown(first))
            return true;
          const moved = wheel ? ((performance.now() - started) * 120) / 16 : 0;
          if (wheel) el.scrollTop = down ? Math.min(from + moved, from + maxPx) : Math.max(0, from - moved);
          else el.scrollTop = down ? el.scrollTop + step() : Math.max(0, el.scrollTop - step());
          // oxlint-disable-next-line no-await-in-loop -- rAF ticks advance the simulated scroll and its frame counters together
          await new Promise(requestAnimationFrame);
          frames++;
          if (blank()) blankFrames++;
          peakEditors = Math.max(peakEditors, editors());
        }
        return false;
      };
      await walk(true);
      const scrolledPx = el.scrollTop;
      const backAtTop = await walk(false);
      return { reachedEnd, backAtTop, scrolledPx, peakEditors, blankFrames, frames };
    },
    { ...paths, wheel: mode === "wheel", maxPx: COMBINED_WHEEL_PX },
  );
  const frames = await h.inPage((p) => p.stopFrames());
  const tbtMs = totalBlockingTime(await h.longTasksSince(t0));
  const slow = frames.filter((f) => f > 33);
  const slowFrameMs = slow.reduce((sum, f) => sum + f, 0);
  const totalMs = frames.reduce((sum, f) => sum + f, 0);
  return {
    openMs,
    ...frameSummary(frames, refresh),
    slowFramesPct: frames.length ? (100 * slow.length) / frames.length : 0,
    slowFrameMs,
    slowTimePct: totalMs ? (100 * slowFrameMs) / totalMs : 0,
    tbtMs,
    peakEditors: pass.peakEditors,
    blankFrames: pass.blankFrames,
    scrollFrames: pass.frames,
    blankPct: pass.frames ? (100 * pass.blankFrames) / pass.frames : 0,
    scrolledPx: pass.scrolledPx,
    reachedEnd: pass.reachedEnd ? 1 : 0,
    backAtTop: pass.backAtTop ? 1 : 0,
    domNodes: (await h.counters()).Nodes ?? NaN,
  };
}

const combinedDiff: Scenario = {
  id: "combinedDiff",
  title: `Wheel through an all-in-one diff of ${COMBINED_FILES} files`,
  run: (h) => combinedDiffScroll(h, "wheel"),
};

const combinedDiffStress: Scenario = {
  id: "combinedDiffStress",
  title: `Scroll an all-in-one diff of ${COMBINED_FILES} files a screen a frame`,
  run: (h) => combinedDiffScroll(h, "stress"),
};

export const SCENARIOS: Scenario[] = [
  startup,
  gitLog,
  gitLogScrollbar,
  resizePanels,
  toolWindows,
  combinedDiff,
  combinedDiffStress,
];
