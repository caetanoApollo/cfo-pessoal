import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "web",
  base: "./",
  plugins: [react()],
  build: { outDir: "../dist-web", emptyOutDir: true, target: "es2022" },
  server: { fs: { allow: [".."] } },
  // PGlite traz o Postgres em WebAssembly; o pré-empacotamento do Vite quebraria os arquivos dele.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
});
