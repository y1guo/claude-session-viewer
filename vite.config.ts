import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The SPA is served by the Hono server in production; in dev, Vite proxies /api to it.
export default defineConfig({
  plugins: [react()],
  root: "src/web",
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: {
    port: 7789,
    proxy: { "/api": "http://127.0.0.1:7788" },
  },
});
