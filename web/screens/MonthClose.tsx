import { useMemo, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { closedMonths, entriesOf, monthClose } from "../../src/engines/monthClose";
import { categoryLabel } from "../../src/ledger/categories";
import { dayMonth } from "../format";
import { M } from "../privacy";

const MONTH_NAME = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthName = (m: string) => `${MONTH_NAME[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}`;

/** Fechamento: o resumo de um mês encerrado. Abre no último mês fechado. */
export function MonthClose({ d }: { d: Dashboard }) {
  const months = useMemo(() => closedMonths(d), [d]);
  const [month, setMonth] = useState(() => {
    const h = new URLSearchParams(location.hash.split("?")[1] ?? "").get("mes");
    return h && months.includes(h) ? h : months[0];
  });
  const entries = useMemo(() => entriesOf(d), [d]);
  const c = useMemo(() => (month ? monthClose(d, month, entries) : null), [d, month, entries]);

  if (!month || !c)
    return (
      <div className="page">
        <header className="page-head">
          <h1>Fechamento</h1>
          <p className="lead">Ainda não há um mês completo nos dados.</p>
        </header>
      </div>
    );

  const vsAvg = c.avg3Spent !== null && c.avg3Spent > 0n ? Number(((c.spent - c.avg3Spent) * 1000n) / c.avg3Spent) / 10 : null;
  const worthDelta = c.worthStart !== null && c.worthEnd !== null ? c.worthEnd - c.worthStart : null;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Fechamento</h1>
        <label className="close-pick">
          <span className="sr-only">Mês</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)}>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthName(m)}
              </option>
            ))}
          </select>
        </label>
        <p className="lead">
          Em {monthName(month)} entrou <M v={c.income} />, saiu <M v={c.spent} /> em gastos e{" "}
          {c.net >= 0n ? (
            <>
              sobrou <M v={c.net} />
            </>
          ) : (
            <>
              faltou <M v={-c.net} />
            </>
          )}
          {c.savingsRate !== null && <> ({Math.round(c.savingsRate * 100)}% da renda)</>}.
          {vsAvg !== null && (
            <>
              {" "}
              O gasto ficou {Math.abs(vsAvg).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% {vsAvg >= 0 ? "acima" : "abaixo"} da média dos três meses
              anteriores.
            </>
          )}
        </p>
      </header>

      <div className="two">
        <section className="card" aria-labelledby="fc-num">
          <h2 id="fc-num">Números do mês</h2>
          <ul className="kv">
            <li>
              <span>Entrou</span>
              <M v={c.income} />
            </li>
            <li>
              <span>Gasto</span>
              <M v={c.spent} />
            </li>
            <li>
              <span>Resultado</span>
              <M v={c.net} signed />
            </li>
            {c.prevSpent !== null && (
              <li>
                <span>Gasto do mês anterior</span>
                <M v={c.prevSpent} />
              </li>
            )}
            {c.avg3Spent !== null && (
              <li>
                <span>Média de gasto dos 3 meses anteriores</span>
                <M v={c.avg3Spent} />
              </li>
            )}
            {worthDelta !== null && (
              <li>
                <span>Patrimônio no mês</span>
                <M v={worthDelta} signed />
              </li>
            )}
          </ul>
        </section>

        <section className="card" aria-labelledby="fc-cat">
          <h2 id="fc-cat">O que mudou</h2>
          {c.up.length === 0 && c.down.length === 0 ? (
            <p className="support">Sem meses anteriores para comparar.</p>
          ) : (
            <ul className="kv">
              {c.up.map((r) => (
                <li key={`u${r.category}`}>
                  <span>{categoryLabel(r.category)}</span>
                  <span className="bad">
                    +<M v={r.delta} />
                  </span>
                </li>
              ))}
              {c.down.map((r) => (
                <li key={`d${r.category}`}>
                  <span>{categoryLabel(r.category)}</span>
                  <span className="good">
                    -<M v={-r.delta} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="support">Contra a média dos três meses anteriores.</p>
        </section>
      </div>

      <div className="two">
        <section className="card" aria-labelledby="fc-big">
          <h2 id="fc-big">Maiores gastos</h2>
          <ul className="kv">
            {c.biggest.map((b, i) => (
              <li key={i}>
                <span>
                  {b.who}
                  <small className="muted">
                    {" "}
                    {dayMonth(b.date)} · {categoryLabel(b.category)}
                  </small>
                </span>
                <M v={b.value} />
              </li>
            ))}
          </ul>
        </section>
        {c.budgets.length > 0 && (
          <section className="card" aria-labelledby="fc-bud">
            <h2 id="fc-bud">Limites</h2>
            <ul className="kv">
              {c.budgets.map((b) => (
                <li key={b.category}>
                  <span>{categoryLabel(b.category)}</span>
                  <span className={b.left < 0n ? "bad" : "good"}>
                    <M v={b.spent} /> de <M v={b.available} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
