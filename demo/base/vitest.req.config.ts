// Runs only the requirement tests (tests/requirements/*.req.ts), which the default config excludes.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/requirements/**/*.req.ts"],
  },
});
