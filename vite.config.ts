/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import process from "node:process";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(() => ({
  // Relative asset URLs keep both desktop bundles and reverse-proxied web deployments subpath-agnostic.
  base: "./",
  define: {
    "import.meta.env.VITE_VIEWPORT": JSON.stringify("width=device-width, initial-scale=1.0"),
  },
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
      // `invoke` with remote-development routing (src/platform/tauriCore.ts).
      {
        find: /^@tauri-apps\/api\/core$/,
        replacement: fileURLToPath(new URL("./src/platform/tauriCore.ts", import.meta.url)),
      },
    ],
  },
  // Tauri: keep Rust errors visible, fixed port, don't watch the backend.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host } : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"],
    },
  },
  optimizeDeps: { entries: ["index.html"] },
  build: {
    target: "safari15.4",
    // No source maps in the shipped bundle: Tauri embeds every file in `dist/`,
    // and the maps added ~17 MB (brotli-compressed) to the app for no runtime benefit.
    sourcemap: false,
  },
  test: {
    pool: "threads",
    environment: "jsdom",
    globals: false,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "perf/**/*.test.ts", "scripts/**/*.test.ts"],
  },
}));
