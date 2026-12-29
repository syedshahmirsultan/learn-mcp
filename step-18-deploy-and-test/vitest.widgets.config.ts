import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * The WIDGET unit tests (widgets/<name>/*.test.tsx), apart from the server's
 * tests in vitest.config.ts: a widget runs in the host's browser, not in the
 * Workers runtime. happy-dom is a simulated browser, so these tests see what a
 * widget says and does, in seconds and without a database. They can't see how
 * it looks, or whether a real host shows it: that is checked in Claude and ChatGPT.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "happy-dom",
    include: ["widgets/**/*.test.tsx"],
    restoreMocks: true,
  },
});
