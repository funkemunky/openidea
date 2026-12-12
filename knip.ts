import type { KnipConfig } from "knip";

const config: KnipConfig = {
  // Entries come from the Vite (index.html), Vitest, Playwright and package.json script plugins;
  // standalone browser fixtures are loaded by their own HTML pages.
  entry: ["e2e/*.fixture.{ts,tsx}", "perf/**/*.fixture.{ts,tsx}"],
  project: [
    "src/**/*.{ts,tsx,css}",
    "!src/editor/core/cm/angular/parser.terms.ts",
    "!src/editor/core/cm/jsp/parser.terms.ts",
    "!src/editor/core/cm/astro/parser.terms.ts",
    "!src/editor/core/cm/django/parser.terms.ts",
    "!src/editor/core/cm/freemarker/parser.terms.ts",
    "scripts/**/*.ts",
    "perf/**/*.ts",
    "e2e/**/*.ts",
  ],
  ignoreExportsUsedInFile: true,
  // System tools used by formatting.
  ignoreBinaries: ["rustfmt"],
  // Referenced from src/styles/fonts.css by @font-face url(), which the CSS compiler below
  // does not see.
  ignoreDependencies: ["@fontsource-variable/inter", "@fontsource-variable/jetbrains-mono"],
  compilers: {
    // CSS Modules also import their dependencies through `composes`.
    css: (text: string) =>
      [
        ...text.matchAll(/(?<=@)import[^;]+/g),
        ...[...text.matchAll(/\bcomposes\s*:[^;]*?\bfrom\s*(["'][^"']+["'])/g)].map((match) => `import ${match[1]}`),
      ].join("\n"),
  },
};

export default config;
