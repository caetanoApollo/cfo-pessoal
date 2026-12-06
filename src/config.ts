import { resolve } from "node:path";

/** Configuração lida do ambiente. As credenciais ficam no .env da sua máquina, nunca no repositório. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const missing = ["PLUGGY_CLIENT_ID", "PLUGGY_CLIENT_SECRET"].filter((k) => !env[k]);
  return {
    clientId: env.PLUGGY_CLIENT_ID ?? "",
    clientSecret: env.PLUGGY_CLIENT_SECRET ?? "",
    itemIds: (env.PLUGGY_ITEM_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    dataDir: resolve(env.CFO_DATA_DIR ?? "data/cfo"),
    includePending: env.CFO_INCLUDE_PENDING === "1",
    /** Segredos de assinatura dos webhooks (whsec_...): o atual e, durante uma troca, o anterior. */
    webhookSecrets: [env.PLUGGY_WEBHOOK_SECRET, env.PLUGGY_WEBHOOK_SECRET_PREVIOUS].filter((s): s is string => !!s),
    /** Porta separada só para o webhook, para expor esse caminho sem expor o app. */
    webhookPort: env.WEBHOOK_PORT ? Number(env.WEBHOOK_PORT) : null,
    /** De quantas em quantas horas o servidor busca dados novos sozinho. 0 desliga. */
    autoSyncHours: autoSyncHours(env.AUTO_SYNC_HOURS),
    missing,
  };
}

/** Padrão 3 horas: o MeuPluggy lê os bancos uma vez por dia em horário próprio, então isso pega a leitura no máximo 3 horas depois. */
function autoSyncHours(v: string | undefined): number {
  if (v === undefined || v.trim() === "") return 3;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 3;
}
