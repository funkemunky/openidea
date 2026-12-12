/**
 * Settings › Editor › File Types: the user's file name / hashbang patterns per
 * language (`files.fileTypes`) and per-file Override File Type
 * (`files.fileTypeOverrides`, project scope). The backend registry
 * (`ide-language`) detects languages with them; this module holds the shared
 * model and mirrors the name matching for the UI (file icons).
 */
import type { LanguageInfo_Serialize as LanguageInfo } from "./ipc";

function extension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}
export const isSvgPath = (path: string) => extension(path) === "svg";

export interface FileTypeAssociation {
  /** Added file name patterns (`*.foo`, `Jenkinsfile`, `Dockerfile.*`). */
  patterns: string[];
  /** Patterns of the language definition the user removed. */
  removedPatterns: string[];
  /** Interpreters run by a `#!` first line (`node`). */
  hashbangs: string[];
}

export type FileTypeAssociations = Record<string, FileTypeAssociation>;

const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? [
        ...new Set(
          v
            .filter((x): x is string => typeof x === "string")
            .map((x) => x.trim())
            .filter(Boolean),
        ),
      ]
    : [];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function validateFileTypes(raw: unknown): FileTypeAssociations {
  const out: FileTypeAssociations = {};
  if (!isObj(raw)) return out;
  for (const [id, a] of Object.entries(raw)) {
    if (!id.trim() || !isObj(a)) continue;
    out[id] = {
      patterns: strings(a.patterns),
      removedPatterns: strings(a.removedPatterns),
      hashbangs: strings(a.hashbangs),
    };
  }
  return out;
}

export function validateFileTypeOverrides(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(raw)) return out;
  for (const [path, lang] of Object.entries(raw))
    if (path.trim() && typeof lang === "string" && lang.trim()) out[path] = lang.trim();
  return out;
}

/** Settings key of a file: project-relative inside the project, else absolute. */
export function overrideKey(path: string, root: string | null): string {
  return root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
}

/** `*` matches any run of characters, `?` one (as `ide-language`'s file name patterns). */
export function wildcardMatch(pattern: string, name: string): boolean {
  const re = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".")}$`,
    "s",
  );
  return re.test(name);
}

/** Language a user-added pattern assigns to `fileName` (null: none applies). */
export function userFileType(assoc: FileTypeAssociations, fileName: string): string | null {
  const lower = fileName.toLowerCase();
  let glob: { id: string; len: number } | null = null;
  let ext: { id: string; len: number } | null = null;
  for (const [id, a] of Object.entries(assoc)) {
    for (const p of a.patterns) {
      const simpleExt = /^\*\.[^*?]+$/.test(p);
      if (!/[*?]/.test(p)) {
        if (p === fileName) return id;
      } else if (simpleExt) {
        const e = p.slice(1).toLowerCase();
        if (lower.endsWith(e) && lower.length > e.length && (!ext || e.length > ext.len)) ext = { id, len: e.length };
      } else if (wildcardMatch(p, fileName) && (!glob || p.length > glob.len)) glob = { id, len: p.length };
    }
  }
  return glob?.id ?? ext?.id ?? null;
}

/** File name standing for a language when picking its icon (`x.py`). */
export function sampleFileName(lang: Pick<LanguageInfo, "extensions" | "filenames">): string | null {
  if (lang.extensions[0]) return `file.${lang.extensions[0]}`;
  return lang.filenames?.find((n) => !/[*?]/.test(n)) ?? null;
}
