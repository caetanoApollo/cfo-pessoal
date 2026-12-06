import { useMemo, useState } from "react";
import type { Dashboard } from "../../../src/demo/pipeline";
import { categoriesForMonth, monthlyTotals, previousMonth } from "../../../src/engines/analysis";
import { budgetStatus, type BudgetStatus } from "../../../src/engines/plans";
import { CATEGORIES, categoryLabel } from "../../../src/ledger/categories";
import { monthOf } from "../../../src/domain/dates";
import { toInput, useSave } from "../../api";
import { parseBRLInput, pct } from "../../format";
import { M } from "../../privacy";
import { useSpend } from "../../useSpend";

const STATE_TEXT: Record<BudgetStatus["state"], string> = { ok: "no ritmo", attention: "acima do ritmo", over: "estourou" };

/** Barra de um limite: gasto contra o disponível, com a marca de onde deveria estar hoje. */
export function BudgetBar({ s, partial }: { s: BudgetStatus; partial: boolean }) {
  const width = s.available > 0n ? Math.min(100, pct(s.spent, s.available)) : 100;
  const mark = s.available > 0n ? Math.min(100, pct(s.expectedByNow, s.available)) : 0;
  return (
    <span className={`budget-track ${s.state}`}>
      <i style={{ width: `${Math.max(1, width)}%` }} />
      {partial && s.state !== "over" && <b className="budget-mark" style={{ left: `${mark}%` }} title="Ritmo esperado até hoje" />}
    </span>
  );
}

/**
 * Limites por categoria. A sobra de um mês (ou o estouro) passa para o seguinte quando a opção está
 * ligada. "Acima do ritmo" compara com o gasto esperado até hoje, gastando por igual no mês.
 */
export function Budgets({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const { entries, asOf } = useSpend(d);
  const month = monthOf(asOf);
  const budgets = d.data.budgets ?? [];
  const status = useMemo(() => budgetStatus(entries, budgets, month, asOf), [entries, budgets, month, asOf]);
  const [editing, setEditing] = useState<string | "new" | null>(null);

  // Sugestão: média dos três meses fechados de cada categoria, arredondada para cima em R$ 50.
  const suggestion = useMemo(() => {
    const out = new Map<string, bigint>();
    const months = [previousMonth(month), previousMonth(previousMonth(month)), previousMonth(previousMonth(previousMonth(month)))];
    for (const c of CATEGORIES) {
      const total = monthlyTotals(
        entries.filter((e) => e.category === c.key),
        months,
      ).reduce((s, m) => s + m.total, 0n);
      const avg = total / 3n;
      if (avg > 0n) out.set(c.key, ((avg + 4999n) / 5000n) * 5000n);
    }
    return out;
  }, [entries, month]);
  const used = new Set(budgets.map((b) => b.category));
  const free = categoriesForMonth(entries, month, 3)
    .map((c) => c.category)
    .concat(CATEGORIES.map((c) => c.key))
    .filter((c, i, all) => all.indexOf(c) === i && !used.has(c));

  return (
    <article className="card budgets" aria-labelledby="budgets-h">
      <div className="card-head">
        <h2 id="budgets-h">Limites do mês</h2>
        {live && editing === null && free.length > 0 && (
          <button className="btn-quiet" onClick={() => setEditing("new")}>
            Novo limite
          </button>
        )}
      </div>
      {status.length === 0 && editing === null && (
        <p className="support">
          Um teto por categoria, como Restaurantes até R$ 600. O que sobrar passa para o mês seguinte, se você quiser.
          {!live && " Para criar, abra pelo servidor local (npm run start)."}
        </p>
      )}
      <ul className="budget-list">
        {status.map((s) => {
          const b = budgets.find((x) => x.category === s.category)!;
          return editing === s.category ? (
            <li key={s.category}>
              <BudgetForm category={s.category} limit={b.limit} rollover={b.rollover} month={month} reload={reload} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={s.category}>
              <div className="budget-top">
                <span className="budget-name">{categoryLabel(s.category)}</span>
                <span className={`budget-left ${s.state}`}>
                  {s.left >= 0n ? (
                    <>
                      sobram <M v={s.left} />
                    </>
                  ) : (
                    <>
                      passou <M v={-s.left} />
                    </>
                  )}
                </span>
              </div>
              <BudgetBar s={s} partial />
              <div className="budget-meta">
                <span>
                  <M v={s.spent} /> de <M v={s.available} />
                  {s.carried !== 0n && (
                    <>
                      {" "}
                      ({s.carried > 0n ? "+" : "-"}
                      <M v={s.carried < 0n ? -s.carried : s.carried} /> do mês passado)
                    </>
                  )}{" "}
                  · {STATE_TEXT[s.state]}
                </span>
                {live && (
                  <button className="link" onClick={() => setEditing(s.category)}>
                    Editar
                  </button>
                )}
              </div>
            </li>
          );
        })}
        {editing === "new" && (
          <li>
            <BudgetForm free={free} suggestion={suggestion} month={month} reload={reload} onDone={() => setEditing(null)} />
          </li>
        )}
      </ul>
    </article>
  );
}

function BudgetForm({
  category,
  limit,
  rollover,
  free,
  suggestion,
  month,
  reload,
  onDone,
}: {
  category?: string;
  limit?: bigint;
  rollover?: boolean;
  free?: string[];
  suggestion?: Map<string, bigint>;
  month: string;
  reload: () => Promise<void>;
  onDone: () => void;
}) {
  const [cat, setCat] = useState(category ?? free?.[0] ?? "");
  const [value, setValue] = useState(limit ? toInput(limit) : suggestion?.get(free?.[0] ?? "") ? toInput(suggestion.get(free![0]!)!) : "");
  const [roll, setRoll] = useState(rollover ?? true);
  const { busy, error, save } = useSave(reload);
  const v = parseBRLInput(value);
  const send = async (lim: bigint | null) => {
    if (await save("./api/budgets", { category: cat, limit: lim === null ? null : String(lim), rollover: roll, month })) onDone();
  };
  return (
    <form
      className="goal-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (v && v > 0n) send(v);
      }}
    >
      <div className="row3">
        <label>
          <span className="label">Categoria</span>
          {category ? (
            <input value={categoryLabel(category)} disabled />
          ) : (
            <select
              value={cat}
              onChange={(e) => {
                setCat(e.target.value);
                const s = suggestion?.get(e.target.value);
                if (s) setValue(toInput(s));
              }}
            >
              {free!.map((c) => (
                <option key={c} value={c}>
                  {categoryLabel(c)}
                </option>
              ))}
            </select>
          )}
        </label>
        <label>
          <span className="label">Limite por mês</span>
          <span className="money-in">
            <span>R$</span>
            <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="600" autoFocus />
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={roll} onChange={(e) => setRoll(e.target.checked)} />
          Sobra passa para o mês seguinte
        </label>
      </div>
      {!category && !!suggestion?.get(cat) && (
        <p className="support">
          Média dos três últimos meses: <M v={suggestion.get(cat)!} />, arredondada.
        </p>
      )}
      {error && <p className="connect-msg">{error}</p>}
      <div className="form-foot">
        {category && (
          <button type="button" className="link bad-link" disabled={busy} onClick={() => send(null)}>
            Tirar limite
          </button>
        )}
        <button type="button" className="btn-quiet" onClick={onDone} disabled={busy}>
          Cancelar
        </button>
        <button type="submit" className="btn-primary" disabled={busy || !v || v <= 0n}>
          Salvar
        </button>
      </div>
    </form>
  );
}
