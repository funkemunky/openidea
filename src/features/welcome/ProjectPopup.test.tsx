import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { OpenProject, RecentProject, RecentProjectGroup } from "@/platform/ipc";

let open: OpenProject[] = [];
let recent: RecentProject[] = [];
let groups: RecentProjectGroup[] = [];

const openRecent = vi.fn();
vi.mock("./recent", async (importOriginal) => {
  const real = await importOriginal<typeof import("./recent")>();
  return { ...real, openRecent: (...a: unknown[]) => openRecent(...a) };
});

vi.mock("@/platform/ipc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/platform/ipc")>();
  return {
    ...real,
    isTauri: () => true,
    commands: {
      ...real.commands,
      recentProjects: async () => recent,
      recentProjectGroups: async () => groups,
      windowOpenProjects: async () => ({ status: "ok", data: open }),
    },
  };
});
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/Users/me" }));

import { ProjectPopup } from "./ProjectPopup";

const project = (name: string, at: number): RecentProject => ({
  path: `/w/${name}`,
  name,
  openedAtMs: at,
  branch: null,
});

beforeEach(() => {
  openRecent.mockClear();
});

describe("ProjectPopup", () => {
  it("lists open repositories separately from recent repositories", async () => {
    open = [
      { name: "first", root: "/w/first", current: true },
      { name: "second", root: "/w/second", current: false },
    ];
    recent = [project("first", 2), project("second", 1), project("other", 0)];
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} />
        <ProjectPopup anchor={anchor} onClose={() => {}} />
      </>,
    );
    await screen.findByText("Open Projects");
    const list = screen.getByRole("listbox");
    const text = list.textContent ?? "";
    expect(text.indexOf("Open Projects")).toBeLessThan(text.indexOf("first"));
    expect(text.indexOf("second")).toBeLessThan(text.indexOf("Recent Projects"));
    expect(text.indexOf("Recent Projects")).toBeLessThan(text.indexOf("other"));
    expect(within(list).getAllByText("first")).toHaveLength(1);
  });

  it("lists recent projects in recency order regardless of Welcome groups", async () => {
    open = [{ name: "current", root: "/w/current", current: true }];
    recent = [project("current", 9), project("example-web", 5), project("loose", 4), project("example-api", 3)];
    groups = [
      { name: "Frontend", paths: ["/w/example-web"], expanded: true },
      { name: "Backend", paths: ["/w/example-api", "/w/current"], expanded: false },
    ];
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} />
        <ProjectPopup anchor={anchor} onClose={() => {}} />
      </>,
    );
    await screen.findByText("Open Projects");
    await screen.findByText("Recent Projects");
    const text = screen.getByRole("listbox").textContent ?? "";
    const order = ["Recent Projects", "example-web", "loose", "example-api"];
    expect(order.map((t) => text.indexOf(t))).toEqual([...order.map((t) => text.indexOf(t))].sort((a, b) => a - b));
    expect(order.every((t) => text.includes(t))).toBe(true);
    // The open project stays under Open Projects only.
    expect(within(screen.getByRole("listbox")).getAllByText("current")).toHaveLength(1);
    expect(text).not.toContain("Frontend");
    expect(text).not.toContain("Backend");
  });

  it("opens a recent project in a new window with Shift or Ctrl, in this one with Alt", async () => {
    open = [{ name: "current", root: "/w/current", current: true }];
    groups = [];
    recent = [project("current", 9), project("example-web", 5)];
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} />
        <ProjectPopup anchor={anchor} onClose={() => {}} />
      </>,
    );
    await screen.findByText("Recent Projects");
    const row = within(screen.getByRole("listbox")).getByText("example-web").closest('[role="option"]')!;
    const exampleWeb = expect.objectContaining({ path: "/w/example-web" });
    fireEvent.click(row, { shiftKey: true });
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, "new");
    fireEvent.click(row, { ctrlKey: true });
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, "new");
    fireEvent.click(row, { altKey: true });
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, "same");
    // A plain click follows "Open project in".
    fireEvent.click(row);
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, null);
  });

  it("gives the selected recent project the same choice with Enter", async () => {
    open = [{ name: "current", root: "/w/current", current: true }];
    groups = [];
    recent = [project("current", 9), project("example-web", 5)];
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} />
        <ProjectPopup anchor={anchor} onClose={() => {}} />
      </>,
    );
    await screen.findByText("Recent Projects");
    const list = screen.getByRole("listbox");
    fireEvent.mouseMove(within(list).getByText("example-web").closest('[role="option"]')!);
    const exampleWeb = expect.objectContaining({ path: "/w/example-web" });
    fireEvent.keyDown(list, { key: "Enter", ctrlKey: true });
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, "new");
    fireEvent.keyDown(list, { key: "Enter", altKey: true });
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, "same");
    fireEvent.keyDown(list, { key: "Enter" });
    expect(openRecent).toHaveBeenLastCalledWith(exampleWeb, null);
  });

  it("shows local recents and filters stored remote entries", async () => {
    open = [{ name: "current", root: "/w/current", current: true }];
    groups = [];
    recent = [
      { path: "ssh://devbox/srv/remote", name: "remote", openedAtMs: 90, branch: null },
      { path: "/Users/me/git/gocommon", name: "gocommon", openedAtMs: 80, branch: "main" },
      { path: "/Users/me/git/superpowers", name: "superpowers", openedAtMs: 50, branch: null },
    ];
    const anchor = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={anchor} />
        <ProjectPopup anchor={anchor} onClose={() => {}} />
      </>,
    );
    await screen.findByText("Recent Projects");
    const list = screen.getByRole("listbox");
    expect(list.textContent).toContain("~/git/gocommon");
    expect(list.textContent).toContain("~/git/superpowers");
    expect(list.textContent).not.toContain("remote");
    for (const key of "gocommon") fireEvent.keyDown(list, { key });
    expect(within(list).getAllByRole("option")).toHaveLength(1);
  });
});
