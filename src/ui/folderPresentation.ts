/** Shared folder-role, module-glyph, and package-icon resolution for Project and Commit trees. */
import { effectiveRoots, rootFor, rootRole, type FolderRole, type RootFolder } from "@/platform/languageSettings";
import { basename, relativePath, useProject } from "@/platform/project";
import { webResourceRoots } from "@/platform/projectFacets";
import type { AttachedProject } from "@/platform/projectRoots";
import { folderIconName, themedFolderIconName, type FolderKind, type IconName } from "./icons";

const ROLE_KIND: Record<FolderRole, FolderKind> = {
  source: "source",
  test: "test",
  resources: "resources",
  testResources: "testResources",
  excluded: "excluded",
};

export interface ProjectScope {
  ownerRoot: string | null;
  ownerRoots: readonly RootFolder[];
  ownerDetected: readonly RootFolder[];
  attachedMember: boolean;
}

/** Resolves the Project Structure scope holding `path` (attached workspace member or main project). */
export function projectScopeForPath(
  path: string,
  root: string | null,
  roots: readonly RootFolder[],
  detected: readonly RootFolder[] = [],
  attached: readonly AttachedProject[] = [],
): ProjectScope {
  const member = attached
    .filter((p) => path === p.root || path.startsWith(`${p.root}/`))
    .sort((a, b) => b.root.length - a.root.length)[0];
  if (member) {
    return {
      ownerRoot: member.root,
      ownerRoots: effectiveRoots(member.detected, member.structure),
      ownerDetected: member.detected,
      attachedMember: true,
    };
  }
  return {
    ownerRoot: root,
    ownerRoots: roots,
    ownerDetected: detected,
    attachedMember: false,
  };
}

/**
 * Project Structure marks and roots detected from build files. Like IDEA, only
 * excluded folders get the excluded icon; git-ignored ones keep the plain one.
 */
export function directoryFolderKind(
  path: string,
  roots: readonly RootFolder[],
  root: string | null,
  _detected: readonly RootFolder[] = [],
  excluded = false,
  webRoots: readonly string[] = [],
): FolderKind {
  const rel = root ? (path === root ? "" : relativePath(root, path)) : null;
  const role = rel === null ? null : rootRole(roots, rel);
  const exact = roots.find((r) => r.path === rel);
  if (role && exact?.detectedFrom === null) return ROLE_KIND[role];
  const containing = rel === null ? null : rootFor(roots, rel);
  if (excluded || containing?.kind === "excluded") return "excluded";
  if (webRoots.includes(path)) return "web";
  if (role) return ROLE_KIND[role];
  return basename(path) === ".github" ? "github" : "plain";
}

export interface DirectoryIconOptions {
  path: string;
  root: string | null;
  roots: readonly RootFolder[];
  detected?: readonly RootFolder[];
  attached?: readonly AttachedProject[];
  excluded?: boolean;
  expanded?: boolean;
  holdsOpen?: boolean;
}

/** Icon name for a working-tree directory row, matching the Project tree. */
export function directoryIconName(opts: DirectoryIconOptions): IconName {
  const { path, root, roots, detected = [], attached = [] } = opts;
  const { ownerRoot, ownerRoots, ownerDetected, attachedMember } = projectScopeForPath(
    path,
    root,
    roots,
    detected,
    attached,
  );
  const facets = attachedMember
    ? attached.find((p) => p.root === ownerRoot)?.structure.facets
    : useProject.getState().project?.root === root
      ? useProject.getState().settings?.projectStructure?.facets
      : undefined;
  const webRoots = ownerRoot && facets ? webResourceRoots(ownerRoot, facets) : [];
  const kind = directoryFolderKind(path, ownerRoots, ownerRoot, ownerDetected, !!opts.excluded, webRoots);
  const named = (role: IconName) =>
    themedFolderIconName(basename(path), !!opts.expanded, !!opts.holdsOpen, path, role) ?? role;
  if (kind !== "plain") return named(folderIconName(kind));
  if (ownerRoot && path === ownerRoot) return "module";
  const themed = themedFolderIconName(basename(path), !!opts.expanded, !!opts.holdsOpen, path);
  if (themed) return themed;
  return opts.expanded ? "folder-open" : "folder";
}
