import { defineConfig } from "vitest/config";

// DATABASE_URL vazio: os testes usam sempre PGlite em memória, mesmo numa máquina com Postgres configurado.
export default defineConfig({ test: { root: ".", include: ["test/**/*.test.ts"], env: { DATABASE_URL: "" } } });
