import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  root: resolve(__dirname, "src/web"),
  base: "./",
  build: {
    outDir: resolve(__dirname, "dist/web"),
    emptyOutDir: true,
    target: "es2022",
  },
});
