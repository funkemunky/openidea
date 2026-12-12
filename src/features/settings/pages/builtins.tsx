import { keymapSearchLabels } from "../keymap/model";
import { lazyPage } from "./lazyPage";
import type { PageSpec } from "./spec";

const KeymapPage = lazyPage("keymap", () => import("../keymap/KeymapPage").then((m) => m.KeymapPage));

export const BUILTIN_PAGES: PageSpec[] = [
  {
    id: "keymap",
    title: "Keymap",
    order: 10,
    keywords: ["shortcut", "keyboard", "hotkey", "binding", "preset", "vs code", "intellij"],
    component: KeymapPage,
    dynamicLabels: keymapSearchLabels,
  },
];
