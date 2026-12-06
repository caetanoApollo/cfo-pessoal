import { useMemo } from "react";
import type { Dashboard } from "../src/demo/pipeline";
import { spendEntries, type SpendEntry } from "../src/engines/analysis";
import { displayName } from "../src/ledger/names";

/**
 * Lançamentos de gasto com nome legível de quem recebeu. O mesmo conjunto alimenta o Início, as
 * Transações e a Análise, para os números baterem entre as telas.
 */
export function useSpend(d: Dashboard): { entries: SpendEntry[]; titles: Map<string, string>; asOf: string } {
  return useMemo(() => {
    const names = d.data.names ?? {};
    const cnpj = d.data.cnpjNames ?? {};
    const titles = new Map(d.txs.map((t) => [t.id, displayName(t, names, cnpj)]));
    const tags = d.data.tags ?? {};
    const entries = spendEntries(d.txs, (t) => titles.get(t.id) ?? t.description, { splits: d.data.splits, tagsOf: (t) => tags[t.id] ?? [] });
    return { entries, titles, asOf: d.data.today };
  }, [d]);
}
