/**
 * Feature activation. Each feature exports `activate(): void | (() => void)`
 * that registers actions, tool windows, status items and services, returning
 * a disposer. The editor provides the editor service; app must install its launch
 * barrier before welcome can restore a remembered project.
 */
import { activate as editor } from "@/editor/core";
import { activate as welcome } from "./welcome";
import { activate as vcs } from "./vcs";
import { activate as settings } from "./settings";
import { activate as app } from "./app";
import { activate as github } from "./github";
import { provideEmbeddedTerminal } from "@/workbench/contributions";

function activateSignInTerminal(): () => void {
  provideEmbeddedTerminal(async (host, options) => {
    const runtime = await import("./terminal/embedded");
    return runtime.createEmbeddedTerminal(host, options);
  });
  return () => provideEmbeddedTerminal(undefined);
}

type Activate = () => void | (() => void);

const features: Array<[string, Activate]> = [
  ["editor", editor],
  ["app", app],
  ["welcome", welcome],
  ["vcs", vcs],
  ["settings", settings],
  ["github", github],
  ["github sign-in terminal", activateSignInTerminal],
];

function activateAll(what: string, list: Array<[string, Activate]>): () => void {
  const disposers: Array<() => void> = [];
  for (const [name, activate] of list) {
    try {
      const d = activate();
      if (d) disposers.push(d);
    } catch (e) {
      console.error(`${what} of ${name} failed to activate`, e);
    }
  }
  return () => disposers.reverse().forEach((d) => d());
}

export function activateFeatures(): () => void {
  return activateAll("feature", features);
}
