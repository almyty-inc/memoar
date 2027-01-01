import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Loads the shared engine (generated/, from `npm run build:wasm`) once.
    setupFiles: ["test/setup.ts"],
    coverage: {
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      // The entry points only wire chrome events to the tested modules.
      exclude: ["src/background.ts", "src/ui/popup.ts"],
      // Ratchet only upward.
      thresholds: { lines: 97, functions: 96, branches: 88, statements: 95 },
    },
  },
});
