import { describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { registerEditorBanner } from "@/workbench/contributions";
import { useDocMeta, type DocMeta } from "../model/document";
import { documentBanner, EditorBanners, VirtualBanner } from "./Banner";

describe("editor banners", () => {
  it.each([
    ["codeInsightDisabled", "Code insight is disabled for this file because of its size."],
    ["tooLarge", "The file is too large: editing and code insight are disabled."],
  ] as const)("explains the restrictions for %s", (banner, message) => {
    const off = registerEditorBanner(documentBanner);
    const path = "/p/large.go";
    act(() => useDocMeta.setState({ [path]: { banner } as DocMeta }));
    try {
      render(<EditorBanners path={path} />);
      expect(screen.getByRole("status").textContent).toBe(message);
    } finally {
      off();
    }
  });

  it("shows a read-only notice for a Git revision", () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ repo: "/p", revision: "abc", path: "file.txt" }));
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    render(<VirtualBanner path={`git-revision:${hex}/file.txt`} decompiled={false} description="abc" />);
    expect(screen.getByRole("status").textContent).toContain("File at a Git revision (read-only).");
    expect(screen.getByTitle("abc")).toBeTruthy();
  });

  it("shows the document notice through the banner extension point, before contributed ones", () => {
    const off = [
      registerEditorBanner(documentBanner),
      registerEditorBanner({ id: "test.other", useBanner: () => ({ text: "Other notice" }) }),
    ];
    act(() => useDocMeta.setState({ "/p/a.bin": { banner: "binary" } as DocMeta }));
    render(<EditorBanners path="/p/a.bin" />);
    const notices = screen.getAllByRole("status").map((n) => n.textContent);
    expect(notices).toEqual(["This file appears to be binary and is shown read-only.", "Other notice"]);
    act(() => useDocMeta.setState({ "/p/a.bin": { banner: null } as DocMeta }));
    expect(screen.getAllByRole("status").map((n) => n.textContent)).toEqual(["Other notice"]);
    off.forEach((f) => f());
  });
});
