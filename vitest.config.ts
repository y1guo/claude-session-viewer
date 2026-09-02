import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is src/web (the SPA). Tests cover the server.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    globals: true,
  },
});
