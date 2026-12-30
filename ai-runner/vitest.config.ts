import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./tests/fixtures/elapsed.ts"],
    globalSetup: [
      "./tests/fixtures/cli/build.ts",
      "./tests/fixtures/cli/project-repository.ts",
    ],
  },
});
