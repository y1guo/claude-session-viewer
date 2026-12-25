import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is src/web.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
