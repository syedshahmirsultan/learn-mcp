import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Builds ONE widget (widgets/<name>/index.html) into ONE self-contained HTML
 * file: React, the ext-apps bridge, the widget's code and its CSS all inlined.
 * A host renders a ui:// resource in a sandboxed iframe whose Content
 * Security Policy blocks scripts and styles from other origins, so a widget
 * that loads anything from a CDN renders blank. scripts/build-widgets.ts
 * runs this once per widget folder (single-file output can't hold several
 * pages in one build).
 *
 * This is the WIDGET build. The Worker itself is built by `cf` from
 * vite.config.ts and cloudflare.config.ts.
 */
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    // No source maps or separate assets: everything ends up in the one file.
    sourcemap: false,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    emptyOutDir: true,
  },
});
