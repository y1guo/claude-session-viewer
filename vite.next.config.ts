import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The interface at /next. The same server answers it beside the one at /.
export default defineConfig({
  plugins: [react()],
  root: "src/next",
  base: "/next/",
  build: { outDir: "../../dist/next", emptyOutDir: true },
  server: {
    port: 7790,
    proxy: { "/api/": "http://127.0.0.1:7788" },
  },
});
