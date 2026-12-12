import { afterEach, expect, it } from "vitest";
import type { Commit } from "@/bindings";
import { assignMnemonic, updateBookmarks, useBookmarks } from "../bookmarks/store";
import { installGitLog, toggleCommitBookmark, useGitLog } from "../logStore";
import { commitBookmarkPath } from "../logBookmarks";
import { commitKey } from "../multiRoot";
import { useVcs } from "../store";

const commit = (repo: string, id: string): Commit & { repo: string } => ({
  id,
  shortId: id,
  parents: [],
  refs: [],
  author: "A",
  email: "a@example.com",
  timeMs: 0,
  summary: id,
  message: id,
  repo,
});

afterEach(() => {
  localStorage.clear();
  useVcs.setState({ root: null, repo: null, roots: [] });
  useBookmarks.setState({ scope: null, items: [] });
});

it("persists commit bookmarks per repository and restores them on project switches", () => {
  localStorage.clear();
  const first = commit("/first", "a123");
  const second = commit("/second", "b456");
  useVcs.setState({ root: "/first", repo: "/first", roots: ["/first"] });
  const dispose = installGitLog();
  try {
    toggleCommitBookmark(first);
    expect(useGitLog.getState().bookmarks[commitKey(first)]).toBe("a123");
    updateBookmarks((items) => assignMnemonic(items, commitBookmarkPath(first), 0, first.summary, "A", "Review"));
    expect(localStorage.getItem("openidea.bookmarks.v1:/first")).toContain("Review");
    useVcs.setState({ root: "/second", repo: "/second", roots: ["/second"] });
    expect(useGitLog.getState().bookmarks).toEqual({});
    toggleCommitBookmark(second);
    expect(localStorage.getItem("openidea.bookmarks.v1:/second")).toContain("b456");
    useVcs.setState({ root: "/first", repo: "/first", roots: ["/first"] });
    expect(useGitLog.getState().bookmarks).toEqual({ [commitKey(first)]: "Review" });
    expect(useBookmarks.getState().items[0]).toMatchObject({ mnemonic: "A", description: "Review" });
    expect(useBookmarks.getState().scope).toBe("/first");
  } finally {
    dispose();
  }
});
