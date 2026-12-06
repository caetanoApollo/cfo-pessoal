import { useMemo, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { weeklyReview, weekKey, type ReviewItem } from "../../src/engines/review";
import { categoryLabel } from "../../src/ledger/categories";
import { dayMonth } from "../format";
import { addDays } from "../../src/domain/dates";
import { M } from "../privacy";
import { useSpend } from "../useSpend";
import type { Route } from "../App";

const DONE_KEY = "cfo.review.done";
const readDone = () => {
  try {
    return localStorage.getItem(DONE_KEY);
  } catch {
    return null;
  }
};

const KIND_LABEL: Record<ReviewItem["kind"], string> = {
  banco: "Banco",
  revisar: "Revisar",
  reserva: "Reserva",
  limite: "Limite",
  receber: "A receber",
  assinatura: "Assinatura",
  meta: "Meta",
  valor: "Valor",
};

/**
 * Revisão da semana: o que pede decisão e o resumo dos 7 dias, para fazer em 2 minutos. "Revisei"
 * fica guardado neste aparelho e some na segunda-feira seguinte.
 */
export function Review({ d, go }: { d: Dashboard; go: (r: Route) => void }) {
  const { entries } = useSpend(d);
  const r = useMemo(() => weeklyReview(d, entries), [d, entries]);
  const thisWeek = weekKey(d.data.today);
  const [done, setDone] = useState(readDone);
  const reviewed = done === thisWeek;
  const w = r.week;
  const diff = r.usualWeek > 0n ? Number(((w.total - r.usualWeek) * 100n) / r.usualWeek) : null;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Revisão da semana</h1>
        <p className="lead">
          {r.items.length === 0 ? "Nada pede decisão sua agora." : `${r.items.length === 1 ? "1 coisa pede" : `${r.items.length} coisas pedem`} decisão sua.`} Nos
          últimos 7 dias saiu <M v={w.total} /> em gastos
          {diff !== null && Math.abs(diff) >= 5 ? (
            <>
              , {Math.abs(diff)}% {diff > 0 ? "acima" : "abaixo"} de uma semana normal (<M v={r.usualWeek} />)
            </>
          ) : (
            ", perto de uma semana normal"
          )}
          .
        </p>
      </header>

      <section className="card" aria-labelledby="rv-dec">
        <h2 id="rv-dec">Para decidir</h2>
        {r.items.length === 0 ? (
          <p className="support">Bancos em dia, nada para revisar, limites no ritmo e nenhuma conta atrasada.</p>
        ) : (
          <ul className="review-list">
            {r.items.map((it) => (
              <li key={it.key}>
                <button className="review-item" onClick={() => go(it.route)}>
                  <span className="pill">{KIND_LABEL[it.kind]}</span>
                  <span className="review-text">
                    <b>{it.title}</b>
                    <small>{it.detail}</small>
                  </span>
                  {it.value !== undefined && (
                    <span className="review-val">
                      <M v={it.value} />
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="two">
        <section className="card" aria-labelledby="rv-week">
          <h2 id="rv-week">
            Semana de {dayMonth(w.from)} a {dayMonth(w.to)}
          </h2>
          <ul className="kv">
            <li>
              <span>Gastos</span>
              <M v={w.total} />
            </li>
            <li>
              <span>Semana anterior</span>
              <M v={w.previous} />
            </li>
            {r.topCategories.map((c) => (
              <li key={c.category}>
                <span className="muted">{categoryLabel(c.category)}</span>
                <M v={c.total} />
              </li>
            ))}
            {w.biggest && (
              <li>
                <span>
                  Maior gasto<small className="muted"> {w.biggest.who}</small>
                </span>
                <M v={w.biggest.value} />
              </li>
            )}
            <li className="total-row">
              <span>Livre para decidir hoje</span>
              <M v={r.free} signed />
            </li>
          </ul>
        </section>
        <section className="card" aria-labelledby="rv-next">
          <h2 id="rv-next">Próximos 7 dias</h2>
          {r.upcoming.length === 0 ? (
            <p className="support">Nada vence até {dayMonth(addDays(d.data.today, 7))}.</p>
          ) : (
            <ul className="kv">
              {r.upcoming.map((s) => (
                <li key={s.id}>
                  <span>
                    {s.label}
                    <small className="muted"> {dayMonth(s.date)}</small>
                  </span>
                  <M v={s.amount} signed />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="review-foot">
        {reviewed ? (
          <p className="support">Revisão desta semana feita. A próxima abre na segunda-feira.</p>
        ) : (
          <button
            className="btn-primary"
            onClick={() => {
              try {
                localStorage.setItem(DONE_KEY, thisWeek);
              } catch {
                /* sem armazenamento: só não lembra */
              }
              setDone(thisWeek);
            }}
          >
            Revisei esta semana
          </button>
        )}
      </div>
    </div>
  );
}
