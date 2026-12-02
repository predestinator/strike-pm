import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  base: "./",
  build: { outDir: "../site", emptyOutDir: true, target: "es2022" },
  define: { "process.env": {} },
  server: { host: "127.0.0.1", port: 5173 },
});
