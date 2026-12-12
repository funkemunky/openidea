import { describe, expect, it } from "vitest";
import { overrideKey, userFileType, validateFileTypes, wildcardMatch } from "@/platform/fileTypes";
import { validateSettings } from "../model/schema";

describe("file type associations", () => {
  it("matches user patterns for icons", () => {
    const a = {
      python: { patterns: ["*.foo", "build_*.cfg"], removedPatterns: [], hashbangs: [] },
      shellscript: { patterns: ["Jenkinsfile"], removedPatterns: [], hashbangs: [] },
    };
    expect(userFileType(a, "x.FOO")).toBe("python");
    expect(userFileType(a, "build_dev.cfg")).toBe("python");
    expect(userFileType(a, "Jenkinsfile")).toBe("shellscript");
    expect(userFileType(a, "x.py")).toBeNull();
    expect(wildcardMatch("file?.txt", "file1.txt")).toBe(true);
    expect(wildcardMatch("file?.txt", "file.txt")).toBe(false);
  });

  it("validates stored associations and keeps them in the settings", () => {
    expect(validateFileTypes({ python: { patterns: [" *.foo ", 3, "*.foo"] }, "": {}, x: 1 })).toEqual({
      python: { patterns: ["*.foo"], removedPatterns: [], hashbangs: [] },
    });
    const s = validateSettings({
      files: { fileTypes: { go: { hashbangs: ["gorun"] } }, fileTypeOverrides: { "a/b.txt": "markdown", bad: 1 } },
      projectStructure: { contentRoots: ["/data/shared", "/data/shared"], excludeFiles: "*.log;tmp*" },
    });
    expect(s.files.fileTypes.go?.hashbangs).toEqual(["gorun"]);
    expect(s.files.fileTypeOverrides).toEqual({ "a/b.txt": "markdown" });
    expect(s.projectStructure.contentRoots).toEqual(["/data/shared"]);
    expect(s.projectStructure.excludeFiles).toBe("*.log;tmp*");
  });

  it("keys overrides by project-relative path inside the project", () => {
    expect(overrideKey("/p/src/a.txt", "/p")).toBe("src/a.txt");
    expect(overrideKey("/elsewhere/a.txt", "/p")).toBe("/elsewhere/a.txt");
    expect(overrideKey("/p2/a.txt", "/p")).toBe("/p2/a.txt");
  });
});
