/** Git is always available in the Git manager, including with older saved settings. */
import { create } from "zustand";
import { setContext } from "./context";

export const gitEnabled = (): boolean => true;
export const useGitEnabled = (): boolean => true;

export function installGitEnabledContext(): () => void {
  setContext("gitDisabled", false);
  return () => setContext("gitDisabled", false);
}

export function whileGitEnabled(register: () => () => void): () => void {
  return register();
}

/**
 * The project has a working copy of another system (Subversion), which Enable Git integration
 * does not turn off: the shared version control UI (Commit, log, annotate) stays for it, and
 * what only Git has is hidden by the root's system (`vcsKind`).
 */
/**
 * `menu`: the version control menu's name, as IDEA names it: the project's one system (`git`,
 * `svn`), else `vcs`.
 */
export type VcsMenuName = "git" | "svn" | "vcs";

export const useOtherVcsRoots = create<{ present: boolean; menu: VcsMenuName }>(() => ({
  present: false,
  menu: "git",
}));

export function setOtherVcsRoots(present: boolean, menu: VcsMenuName = "git"): void {
  const s = useOtherVcsRoots.getState();
  if (s.present !== present || s.menu !== menu) useOtherVcsRoots.setState({ present, menu });
}
