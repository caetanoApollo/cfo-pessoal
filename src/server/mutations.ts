/**
 * Edições feitas pela tela (classe, categoria, nome, divisão, etiquetas, limites, metas, gasto
 * pontual). Validação dos campos aqui; regras de negócio em ledger/rebuild e ledger/plansStore.
 *
 * Usado pelo servidor (scripts/serve.ts) e pelo navegador no modo GitHub Pages, que roda o mesmo
 * banco em PGlite dentro da página. Sem node:* aqui.
 */
import type { Db } from "../db/core.js";
import { reclassify, setCategory, setName, setOneOff } from "../ledger/rebuild.js";
import { setBudget, setGoal, setSplit, setTags } from "../ledger/plansStore.js";
import { setSetting } from "../db/repo.js";
import { setInvestmentCost } from "../ledger/investmentsStore.js";
import { setManual, setReceivable } from "../ledger/manual.js";
import { SETTING_RESERVE } from "../data/load.js";
import { addSubscription, ensureVapid, removeSubscription, setPrefs, validSubscription, DEFAULT_PUSH_PREFS, type PushPrefs } from "../notify/store.js";

export type Mutation = (db: Db) => Promise<unknown>;

/** Nome curto da edição para o aviso de "dados mudaram". */
export const MUTATION_REASON: Record<string, string> = {
  "/api/transactions/kind": "reclassificação",
  "/api/transactions/category": "categoria",
  "/api/transactions/name": "nome",
  "/api/transactions/split": "split",
  "/api/transactions/tags": "tags",
  "/api/budgets": "budgets",
  "/api/goals": "goals",
  "/api/transactions/one-off": "gasto pontual",
  "/api/settings/reserve": "reserva",
  "/api/investments/cost": "custo de investimento",
  "/api/manual": "lançamento manual",
  "/api/receivables": "conta a receber",
  "/api/notify/key": "notificações",
  "/api/notify/subscribe": "notificações",
  "/api/notify/unsubscribe": "notificações",
  "/api/notify/prefs": "notificações",
};

const ERR: Record<string, string> = {
  "/api/transactions/kind": "Informe txId, kind (ou null) e scope (one ou same).",
  "/api/transactions/category": "Informe txId, category (ou null) e scope (one ou same).",
  "/api/transactions/name": "Informe txId e name (ou null).",
  "/api/transactions/one-off": "Informe txId e oneOff (true ou false).",
  "/api/settings/reserve": "Informe amount em centavos, como texto de dígitos.",
  "/api/investments/cost": "Informe key e amount (centavos em texto de dígitos, ou null para voltar ao do banco).",
  "/api/manual": "Informe name, side (asset ou liability) e value em centavos, ou id e remove.",
  "/api/receivables": "Informe name, amount em centavos, due (AAAA-MM-DD), today e payer; ou id e remove; ou id e paid (data ou null).",
  "/api/notify/subscribe": "Informe subscription (endpoint https e keys) e label.",
  "/api/notify/unsubscribe": "Informe endpoint ou id.",
  "/api/notify/prefs": "Informe gastos, resumo, alertas e valores como true ou false.",
};

/**
 * A edição pronta para rodar, ou uma mensagem de erro de validação. null quando o caminho não é
 * uma edição conhecida.
 */
export function mutationFor(path: string, b: Record<string, unknown>): Mutation | { error: string } | null {
  if (!(path in MUTATION_REASON)) return null;
  const scope1 = b.scope === "one" || b.scope === "same";
  const job: Mutation | null = (() => {
    switch (path) {
      case "/api/transactions/kind":
        return typeof b.txId === "string" && (b.kind === null || typeof b.kind === "string") && scope1
          ? (db) => reclassify(db, { txId: b.txId as string, kind: b.kind as never, scope: b.scope as "one" | "same" })
          : null;
      case "/api/transactions/category":
        return typeof b.txId === "string" && (b.category === null || typeof b.category === "string") && scope1
          ? (db) => setCategory(db, { txId: b.txId as string, category: b.category as string | null, scope: b.scope as "one" | "same" })
          : null;
      case "/api/transactions/name":
        return typeof b.txId === "string" && (b.name === null || typeof b.name === "string")
          ? (db) => setName(db, { txId: b.txId as string, name: b.name as string | null })
          : null;
      case "/api/transactions/split":
        return typeof b.txId === "string" &&
          (b.parts === null || (Array.isArray(b.parts) && b.parts.every((p) => p && typeof p.category === "string" && typeof p.amount === "string")))
          ? (db) => setSplit(db, { txId: b.txId as string, parts: b.parts as { category: string; amount: string }[] | null })
          : null;
      case "/api/transactions/tags":
        return typeof b.txId === "string" && Array.isArray(b.tags) && b.tags.every((t) => typeof t === "string") && (b.scope === "one" || b.scope === "place")
          ? (db) => setTags(db, { txId: b.txId as string, tags: b.tags as string[], scope: b.scope as "one" | "place" })
          : null;
      case "/api/budgets":
        return typeof b.category === "string" && (b.limit === null || typeof b.limit === "string") && typeof b.rollover === "boolean" && typeof b.month === "string"
          ? (db) => setBudget(db, { category: b.category as string, limit: b.limit as string | null, rollover: b.rollover as boolean, month: b.month as string })
          : null;
      case "/api/goals":
        return typeof b.id === "string" && b.remove === true
          ? (db) => setGoal(db, { id: b.id as string, remove: true })
          : typeof b.name === "string" && typeof b.target === "string" && typeof b.saved === "string" && typeof b.due === "string" && (b.id === undefined || typeof b.id === "string")
            ? (db) => setGoal(db, { id: b.id as string | undefined, name: b.name as string, target: b.target as string, saved: b.saved as string, due: b.due as string })
            : null;
      case "/api/settings/reserve":
        // Centavos em texto (bigint não passa por JSON); limite de R$ 100 milhões contra erro de digitação.
        return typeof b.amount === "string" && /^\d{1,11}$/.test(b.amount)
          ? async (db) => (await setSetting(db, SETTING_RESERVE, BigInt(b.amount as string).toString()), { reserve: b.amount })
          : null;
      case "/api/investments/cost":
        return typeof b.key === "string" && b.key.length < 300 && (b.amount === null || (typeof b.amount === "string" && /^\d{1,11}$/.test(b.amount)))
          ? (db) => setInvestmentCost(db, b.key as string, b.amount === null ? null : BigInt(b.amount as string))
          : null;
      case "/api/manual":
        return typeof b.id === "string" && b.remove === true
          ? (db) => setManual(db, { id: b.id as string, remove: true })
          : typeof b.name === "string" &&
              typeof b.side === "string" &&
              typeof b.value === "string" &&
              (b.id === undefined || typeof b.id === "string") &&
              (b.depreciation === undefined || typeof b.depreciation === "number")
            ? (db) =>
                setManual(db, {
                  id: b.id as string | undefined,
                  name: b.name as string,
                  side: b.side as string,
                  value: b.value as string,
                  depreciation: b.depreciation as number | undefined,
                })
            : null;
      case "/api/receivables":
        if (typeof b.id === "string" && b.remove === true) return (db) => setReceivable(db, { id: b.id as string, remove: true });
        if (typeof b.id === "string" && (b.paid === null || typeof b.paid === "string")) return (db) => setReceivable(db, { id: b.id as string, paid: b.paid as string | null });
        return typeof b.name === "string" &&
          typeof b.amount === "string" &&
          typeof b.due === "string" &&
          typeof b.today === "string" &&
          (b.payer === undefined || typeof b.payer === "string") &&
          (b.id === undefined || typeof b.id === "string")
          ? (db) =>
              setReceivable(db, {
                id: b.id as string | undefined,
                name: b.name as string,
                amount: b.amount as string,
                due: b.due as string,
                today: b.today as string,
                payer: b.payer as string | undefined,
              })
          : null;
      case "/api/notify/key":
        return async (db) => ({ publicKey: (await ensureVapid(db)).publicKey });
      case "/api/notify/subscribe":
        return validSubscription(b.subscription) && typeof b.label === "string"
          ? async (db) => (await ensureVapid(db), addSubscription(db, b.subscription as never, b.label as string))
          : null;
      case "/api/notify/unsubscribe":
        return typeof b.endpoint === "string" || typeof b.id === "string" ? (db) => removeSubscription(db, (b.endpoint ?? b.id) as string) : null;
      case "/api/notify/prefs": {
        const keys = Object.keys(DEFAULT_PUSH_PREFS) as (keyof PushPrefs)[];
        const p = Object.fromEntries(keys.filter((k) => typeof b[k] === "boolean").map((k) => [k, b[k]]));
        return Object.keys(p).length ? (db) => setPrefs(db, p) : null;
      }
      case "/api/transactions/one-off":
        return typeof b.txId === "string" && typeof b.oneOff === "boolean"
          ? async (db) => ({ oneOff: (await setOneOff(db, b.txId as string, b.oneOff as boolean)).length })
          : null;
    }
    return null;
  })();
  return job ?? { error: ERR[path] ?? "Pedido com campos faltando ou de tipo errado." };
}
