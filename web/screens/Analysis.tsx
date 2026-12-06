import { useMemo, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { addDays, monthOf } from "../../src/domain/dates";
import type { Cents } from "../../src/domain/money";
import {
  categoriesForMonth,
  monthCash,
  monthPartPattern,
  monthRange,
  monthToDate,
  tagTotals,
  monthlyTotals,
  previousMonth,
  weekdayPattern,
  whoRanking,
} from "../../src/engines/analysis";
import { categoryLabel } from "../../src/ledger/categories";
import { Bridge, Columns, SegBar, catColor } from "../components/spend-charts";
import { BudgetBar } from "../components/plans/Budgets";
import { budgetStatus } from "../../src/engines/plans";
import { dayMonth, monthLabel, pct } from "../format";
import { M } from "../privacy";
import { useSpend } from "../useSpend";

const MONTH_NAME = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthName = (m: string) => MONTH_NAME[Number(m.slice(5, 7)) - 1]!;
const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const WEEKDAY_LONG = ["o domingo", "a segunda", "a terça", "a quarta", "a quinta", "a sexta", "o sábado"];
const WEEKDAY_IN = ["no domingo", "na segunda", "na terça", "na quarta", "na quinta", "na sexta", "no sábado"];
const PARTS = ["1 a 7", "8 a 14", "15 a 21", "22 ao fim"];
const PATTERN_DAYS = 90;

const lastDayOfMonth = (m: string) => {
  const [y, mm] = m.split("-").map(Number) as [number, number];
  return `${m}-${String(new Date(Date.UTC(y, mm, 0)).getUTCDate()).padStart(2, "0")}`;
};
const abs = (v: Cents) => (v < 0n ? -v : v);
const argmax = (xs: Cents[]) => xs.reduce((best, v, i) => (v > xs[best]! ? i : best), 0);

export function Analysis({ d }: { d: Dashboard }) {
  const { entries, asOf } = useSpend(d);
  const current = monthOf(asOf);
  const months = useMemo(() => {
    const first = entries.reduce((m, e) => (e.date < m ? e.date : m), asOf);
    return monthRange(monthOf(first), current).slice(-12);
  }, [entries, asOf, current]);
  const [month, setMonth] = useState(current);
  const [allWho, setAllWho] = useState(false);
  const partial = month === current;
  const totals = useMemo(() => monthlyTotals(entries, months), [entries, months]);
  const closed = totals.filter((t) => t.month !== current && t.total > 0n);
  const closedAvg = closed.length ? closed.reduce((s, t) => s + t.total, 0n) / BigInt(closed.length) : undefined;
  const total = totals.find((t) => t.month === month)?.total ?? 0n;

  const cats = useMemo(() => categoriesForMonth(entries, month, 3), [entries, month]);
  const budgets = useMemo(() => new Map(budgetStatus(entries, d.data.budgets ?? [], month, asOf).map((b) => [b.category, b])), [entries, d, month, asOf]);
  const tagRows = useMemo(() => tagTotals(entries, `${month}-01`, partial ? asOf : lastDayOfMonth(month)), [entries, month, partial, asOf]);
  const maxTag = tagRows[0]?.total ?? 1n;
  const monthEnd = partial ? asOf : lastDayOfMonth(month);
  const who = useMemo(() => whoRanking(entries, `${month}-01`, monthEnd), [entries, month, monthEnd]);

  // Comparação do topo: mês corrente contra o mesmo ponto do anterior; mês fechado contra a média de 3.
  const mtd = useMemo(() => monthToDate(entries, asOf), [entries, asOf]);
  const prev3 = [previousMonth(month), previousMonth(previousMonth(month)), previousMonth(previousMonth(previousMonth(month)))];
  const prevTotals = prev3.map((m) => monthlyTotals(entries, [m])[0]!.total);
  const avg3 = prevTotals.reduce((s, v) => s + v, 0n) / 3n;
  const ref = partial ? mtd.previousSamePoint : avg3;
  const diff = total - ref;

  const weekday = useMemo(() => weekdayPattern(entries, addDays(asOf, -(PATTERN_DAYS - 1)), asOf), [entries, asOf]);
  const fullMonths = months.filter((m) => m !== current).slice(-3);
  const parts = useMemo(() => monthPartPattern(entries, fullMonths), [entries, fullMonths.join()]);
  const topDay = argmax(weekday);
  const topPart = argmax(parts);
  const weekdayAvg = weekday.reduce((s, v) => s + v, 0n) / 7n;
  const partsTotal = parts.reduce((s, v) => s + v, 0n);

  const risers = cats
    .filter((c) => c.delta > 0n && c.baseline > 0n)
    .sort((a, b) => (b.delta > a.delta ? 1 : -1))
    .slice(0, 3);
  const fallers = cats
    .filter((c) => c.delta < 0n)
    .sort((a, b) => (a.delta > b.delta ? 1 : -1))
    .slice(0, 3);
  const newOnes = cats.filter((c) => c.baseline === 0n && c.total > 0n).slice(0, 2);
  const maxCat = cats[0]?.total ?? 1n;
  // Quantos nomes mostrar de início: o bastante para o card ter a altura do de categorias ao lado.
  const hasChanges = !partial && (risers.length > 0 || fallers.length > 0 || newOnes.length > 0);
  const TOP_WHO = Math.max(
    4,
    Math.min(12, cats.filter((c) => c.total > 0n).length + 1 + (hasChanges ? 4 : 0) + (tagRows.length ? tagRows.length + 2 : 0) + Math.ceil(budgets.size / 2)),
  );
  const maxWho = who[0]?.total ?? 1n;
  const income = d.months.find((m) => m.month === month);
  // Caixa do mês: parte do que sobrou dos meses anteriores, não do zero. Aplicação e resgate não são
  // renda nem gasto, então aparecem como passos próprios.
  const cash = useMemo(() => {
    const ids = new Set(d.data.accounts.filter((a) => a.type === "checking" || a.type === "savings").map((a) => a.id));
    return monthCash(ids, d.data.opening, d.data.openingDate, d.txs, month, asOf);
  }, [d, month, asOf]);
  const f = cash.flows;
  const bridge =
    cash.start === null
      ? []
      : [
          { key: "start", label: "Começou com", value: cash.start, total: true },
          { key: "in", label: "Entrou", value: f.income },
          { key: "spent", label: "Débito e Pix", value: f.spent },
          { key: "card", label: "Fatura", value: f.card },
          { key: "applied", label: "Aplicou", value: f.applied },
          { key: "redeemed", label: "Resgatou", value: f.redeemed },
          { key: "other", label: "Outros", value: f.other },
          { key: "end", label: partial ? "Agora" : "Terminou com", value: cash.end, total: true },
        ].filter((x) => x.total || x.value !== 0n);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Análise</h1>
        <div className="hero">
          <p className="label">{partial ? <>Gasto de {monthName(month)} até hoje</> : <>Gasto de {monthName(month)}</>}</p>
          <div className="hero-row">
            <p className="number-xl">
              <M v={total} animate />
            </p>
            {ref > 0n && (
              <span className="pills">
                <span className={`pill ${diff > 0n ? "bad" : "good"}`}>
                  {diff > 0n ? "↑" : "↓"} {Math.abs(Math.round((Number(diff) / Number(ref)) * 100))}%
                </span>
                <span className={`pill ${diff > 0n ? "bad" : "good"}`}>
                  {diff > 0n ? "+" : "-"}
                  <M v={abs(diff)} />
                </span>
              </span>
            )}
          </div>
          {ref > 0n && (
            <p className="support">{partial ? <>Contra o mesmo ponto de {monthName(previousMonth(month))}.</> : <>Contra a média dos três meses anteriores.</>}</p>
          )}
        </div>
      </header>

      <section className="card" aria-labelledby="mm-h">
        <div className="card-head">
          <h2 id="mm-h">Mês contra mês</h2>
          <span className="hint">Toque num mês para analisá-lo</span>
        </div>
        <Columns
          items={totals.map((t) => ({
            key: t.month,
            label: monthLabel(t.month).split(" ")[0]!,
            value: t.total,
            on: t.month === month,
            title: `${monthLabel(t.month)}: gasto`,
          }))}
          onPick={setMonth}
          avg={closedAvg}
          height={150}
          valueOnAll
        />
        {income && (
          <ul className="stats">
            {cash.start !== null && (
              <li>
                <span>Começou o mês com</span>
                <M v={cash.start} />
              </li>
            )}
            <li>
              <span>{partial ? "Entrou até hoje" : "Entrou"}</span>
              <M v={income.income} />
            </li>
            <li>
              <span>{partial ? "Gasto até hoje" : "Gasto"}</span>
              <M v={income.spent} />
            </li>
            <li>
              <span>{partial ? "Resultado até hoje" : "Resultado do mês"}</span>
              <M v={income.net} signed className={income.net < 0n ? "bad" : ""} />
            </li>
            <li className="hl">
              <span>{partial ? "Na conta agora" : "Terminou com"}</span>
              <M v={cash.end} />
            </li>
            {!partial && (
              <li>
                <span>Poupança</span>
                <b>{income.savingsRate === null ? "sem receita" : `${(income.savingsRate * 100).toFixed(0)}%`}</b>
              </li>
            )}
          </ul>
        )}
        {bridge.length > 2 && (
          <div className="bridge-wrap">
            <h3>Do saldo herdado ao saldo {partial ? "de hoje" : "final"}</h3>
            <Bridge steps={bridge} />
            <p className="support">
              Conta corrente e poupança. O gasto no cartão só sai da conta quando a fatura é paga, por isso aparece como Fatura
              {partial ? " e o resultado do mês pode ficar negativo mesmo com dinheiro em conta" : ""}.
            </p>
          </div>
        )}
      </section>

      <div className="an-cols">
        <div className="col-stack">
          <section className="card" aria-labelledby="cat-h">
            <h2 id="cat-h">
              {cats[0] ? (
                <>
                  {categoryLabel(cats[0].category)} levou {Math.round(cats[0].share)}% do gasto
                </>
              ) : (
                "Gasto por categoria"
              )}
            </h2>
            {cats.length === 0 && <p className="support">Nenhum gasto neste mês.</p>}
            <SegBar parts={cats.filter((c) => c.total > 0n).map((c) => ({ key: c.category, label: categoryLabel(c.category), share: c.share }))} />
            <ul className="hbars">
              {cats
                .filter((c) => c.total > 0n)
                .map((c, i) => (
                  <li key={c.category}>
                    <div className="hb-row">
                      <span className="hb-name">
                        <i className="dot" style={{ background: catColor(i) }} />
                        {categoryLabel(c.category)}
                      </span>
                      <M v={c.total} />
                    </div>
                    <span className="hb-track">
                      <i style={{ width: `${pct(c.total, maxCat)}%`, background: catColor(i) }} />
                    </span>
                    {budgets.get(c.category) && (
                      <span className="hb-budget">
                        <BudgetBar s={budgets.get(c.category)!} partial={partial} />
                        <span className={budgets.get(c.category)!.state}>
                          limite <M v={budgets.get(c.category)!.available} short />
                          {budgets.get(c.category)!.left >= 0n ? (
                            <>
                              , sobram <M v={budgets.get(c.category)!.left} short />
                            </>
                          ) : (
                            <>
                              , passou <M v={-budgets.get(c.category)!.left} short />
                            </>
                          )}
                        </span>
                      </span>
                    )}
                    <span className="hb-sub">
                      {Math.round(c.share)}% · {c.count} {c.count === 1 ? "compra" : "compras"}
                      {c.baseline > 0n && !partial && (
                        <span className={c.delta > 0n ? "bad" : "good"}>
                          {" "}
                          · <M v={abs(c.delta)} short /> {c.delta > 0n ? "acima" : "abaixo"} da média
                        </span>
                      )}
                    </span>
                  </li>
                ))}
            </ul>
          </section>
          {tagRows.length > 0 && (
            <section className="card" aria-labelledby="tag-h">
              <h2 id="tag-h">Por etiqueta</h2>
              <ul className="hbars">
                {tagRows.map((t) => (
                  <li key={t.tag}>
                    <div className="hb-row">
                      <span className="hb-name">#{t.tag}</span>
                      <M v={t.total} />
                    </div>
                    <span className="hb-track thin">
                      <i style={{ width: `${pct(t.total, maxTag)}%` }} />
                    </span>
                    <span className="hb-sub">
                      {t.count === 1 ? "1 compra" : `${t.count} compras`} ·{" "}
                      {t.categories
                        .slice(0, 3)
                        .map((c) => categoryLabel(c.category))
                        .join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="support">Uma compra com duas etiquetas conta nas duas. Marque etiquetas em Transações, tocando no lançamento.</p>
            </section>
          )}
          {!partial && (risers.length > 0 || fallers.length > 0 || newOnes.length > 0) && (
            <section className="card" aria-labelledby="chg-h">
              <h2 id="chg-h">O que mudou contra a média dos três meses anteriores</h2>
              <div className="changes">
                <div>
                  <p className="label">Subiu</p>
                  {risers.length === 0 && newOnes.length === 0 && <p className="support">Nenhuma categoria subiu.</p>}
                  <ul className="kv">
                    {risers.map((c) => (
                      <li key={c.category}>
                        <span>
                          {categoryLabel(c.category)}
                          <small>
                            média <M v={c.baseline} />, agora <M v={c.total} />
                          </small>
                        </span>
                        <span className="bad">
                          +<M v={c.delta} />
                        </span>
                      </li>
                    ))}
                    {newOnes.map((c) => (
                      <li key={c.category}>
                        <span>
                          {categoryLabel(c.category)}
                          <small>não aparecia nos três meses anteriores</small>
                        </span>
                        <span className="bad">
                          +<M v={c.total} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="label">Caiu</p>
                  {fallers.length === 0 && <p className="support">Nenhuma categoria caiu.</p>}
                  <ul className="kv">
                    {fallers.map((c) => (
                      <li key={c.category}>
                        <span>
                          {categoryLabel(c.category)}
                          <small>
                            média <M v={c.baseline} />, agora <M v={c.total} />
                          </small>
                        </span>
                        <span className="good">
                          -<M v={-c.delta} />
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          )}
        </div>
        <div className="col-stack">
          <section className="card" aria-labelledby="who-h">
            <h2 id="who-h">Onde e com quem</h2>
            {who.length === 0 && <p className="support">Nenhum gasto neste mês.</p>}
            <ol className="who">
              {(allWho ? who.slice(0, 20) : who.slice(0, TOP_WHO)).map((w, i) => (
                <li key={w.who}>
                  <span className="who-rank">{i + 1}</span>
                  <span className="who-main">
                    <span className="who-name">{w.who}</span>
                    <span className="who-meta">
                      {categoryLabel(w.category)} · {w.count === 1 ? "1 vez" : `${w.count} vezes`}
                      {w.count > 1 && (
                        <>
                          {" "}
                          · média <M v={w.average} />
                        </>
                      )}{" "}
                      · último {dayMonth(w.last)}
                    </span>
                    <span className="hb-track thin">
                      <i style={{ width: `${pct(w.total, maxWho)}%` }} />
                    </span>
                  </span>
                  <M v={w.total} className="who-total" />
                </li>
              ))}
            </ol>
            {who.length > TOP_WHO && (
              <button className="btn-quiet more-who" onClick={() => setAllWho((v) => !v)} aria-expanded={allWho}>
                {allWho ? "Mostrar menos" : `Mostrar mais ${Math.min(20, who.length) - TOP_WHO}`}
              </button>
            )}
          </section>
        </div>
      </div>

      <div className="an-pair">
        <section className="card" aria-labelledby="wd-h">
          <h2 id="wd-h">
            {weekday[topDay]! > 0n ? (
              <>{WEEKDAY_LONG[topDay]![0]!.toUpperCase() + WEEKDAY_LONG[topDay]!.slice(1)} é o dia em que mais sai dinheiro</>
            ) : (
              "Gasto por dia da semana"
            )}
          </h2>
          <Columns
            items={weekday.map((v, i) => ({ key: String(i), label: WEEKDAYS[i]!, value: v, on: i === topDay, title: `${WEEKDAYS[i]}: média por dia` }))}
            height={130}
            valueOnAll
            avg={weekdayAvg}
          />
          <p className="support">
            Média de cada dia da semana nos últimos {PATTERN_DAYS} dias: {WEEKDAY_IN[topDay]} sai <M v={weekday[topDay]!} />, contra <M v={weekdayAvg} /> num dia comum.
          </p>
        </section>
        <section className="card" aria-labelledby="mp-h">
          <h2 id="mp-h">
            {partsTotal > 0n ? (
              <>
                Os dias {PARTS[topPart]} concentram {Math.round(pct(parts[topPart]!, partsTotal))}% do gasto do mês
              </>
            ) : (
              "Gasto ao longo do mês"
            )}
          </h2>
          <Columns items={parts.map((v, i) => ({ key: String(i), label: PARTS[i]!, value: v, on: i === topPart }))} height={130} valueOnAll avg={partsTotal / 4n} />
          <p className="support">
            Média por mês em {fullMonths.length === 1 ? "1 mês completo" : `${fullMonths.length} meses completos`}
            {fullMonths.length > 0 && <> ({fullMonths.map((m) => monthLabel(m)).join(", ")})</>}. A última faixa tem de 7 a 10 dias, conforme o mês.
          </p>
        </section>
      </div>

      <p className="fine">
        Gasto é despesa menos estorno, pela data da compra. Fatura, transferência entre suas contas e aplicação ficam de fora. A categoria vem do banco; corrija em
        Transações, tocando no lançamento.
      </p>
    </div>
  );
}
