import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

const here = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url));

/** The Supabase functions host the CSP must allow. A placeholder stays when the variable is not set. */
const functionsHost = (env: string | undefined): string => {
  try {
    return new URL(env ?? "").origin;
  } catch {
    return "https://PROJECT_REF.functions.supabase.co";
  }
};

/** Writes the real functions host into dist/_headers (Cloudflare Pages reads that file). */
export const headersPlugin = (): Plugin => ({
  name: "travelos-headers",
  apply: "build",
  async writeBundle(options) {
    const file = `${options.dir ?? "dist"}/_headers`;
    try {
      const text = await readFile(file, "utf8");
      await writeFile(
        file,
        text.replaceAll(
          "__FUNCTIONS_ORIGIN__",
          functionsHost(process.env["VITE_FUNCTIONS_ORIGIN"]),
        ),
      );
    } catch {
      // The widget build does not copy the public folder.
    }
  },
});

export default defineConfig({
  base: "/",
  plugins: [headersPlugin()],
  resolve: {
    alias: [
      {
        find: "@travelos/form-widget",
        replacement: here("../../packages/form-widget/src/index.ts"),
      },
      {
        find: "@travelos/proposal-renderer",
        replacement: here("../../packages/proposal-renderer/src/index.ts"),
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: { input: { p: here("p/index.html") } },
  },
});
