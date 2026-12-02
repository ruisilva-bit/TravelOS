import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

import { requireBuildSettings } from "./vite.config.js";

const here = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

// The website widget: one classic script (no modules) so a plain <script src async> works on any site.
export default defineConfig({
  base: "/",
  publicDir: false,
  plugins: [requireBuildSettings()],
  resolve: {
    alias: [
      {
        find: "@travelos/form-widget",
        replacement: here("../../packages/form-widget/src/index.ts"),
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: here("src/widget-entry.ts"),
      formats: ["iife"],
      name: "TravelOSWidget",
      fileName: () => "widget.js",
    },
  },
});
