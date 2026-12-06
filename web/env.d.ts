/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** dono/repositorio: liga o modo GitHub Pages (dados criptografados no branch cfo-data). */
  readonly VITE_CFO_REPO?: string;
  readonly VITE_CFO_DATA_BRANCH?: string;
  /** Branch onde está o workflow de sync (padrão main). */
  readonly VITE_CFO_WORKFLOW_REF?: string;
}

/** Versão deste build (vite.config.ts). */
declare const __BUILD_ID__: string;
