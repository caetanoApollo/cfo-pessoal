import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Identificador desta versão do app: o commit no GitHub Actions, a hora do build fora dele.
 * Vai embutido no código e em version.json; puxar para baixo compara os dois e recarrega se mudou.
 */
const BUILD_ID = (process.env.GITHUB_SHA ?? "").slice(0, 12) || `local-${Date.now().toString(36)}`;

const versionFile = (): Plugin => ({
  name: "cfo-version",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build: BUILD_ID }) });
  },
});

export default defineConfig({
  root: "web",
  base: "./",
  plugins: [react(), versionFile()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  build: { outDir: "../dist-web", emptyOutDir: true, target: "es2022" },
  server: { fs: { allow: [".."] } },
  // PGlite traz o Postgres em WebAssembly; o pré-empacotamento do Vite quebraria os arquivos dele.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
});
