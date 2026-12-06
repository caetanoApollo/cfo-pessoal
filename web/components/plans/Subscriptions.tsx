import { useState } from "react";
import type { Dashboard } from "../../../src/demo/pipeline";
import type { Subscription } from "../../../src/engines/plans";
import { dayMonth } from "../../format";
import { M } from "../../privacy";
import { prettyLabel } from "../../text";

/** Nome da recorrência: o que o usuário deu ao lugar, senão a descrição limpa. */
export const recurrenceName = (d: Dashboard, key: string, label: string) => (d.data.names ?? {})[key.split("|").slice(1).join("|")] ?? prettyLabel(label);

/**
 * Assinaturas e cobranças que se repetem: quanto custam por mês e por ano, quando vem a próxima,
 * quais subiram de preço e quais pararam de cobrar.
 */
export function Subscriptions({ d }: { d: Dashboard }) {
  const [showStopped, setShowStopped] = useState(false);
  const active = d.subscriptions.filter((s) => s.active);
  const stopped = d.subscriptions.filter((s) => !s.active);
  const monthly = active.reduce((s, x) => s + x.monthly, 0n);
  const raised = active.filter((s) => s.increase);
  const incomes = d.recurrences.filter((r) => r.kind === "income");

  return (
    <article className="card subs" aria-labelledby="subs-h">
      <h2 id="subs-h">Assinaturas e cobranças fixas</h2>
      {active.length === 0 ? (
        <p className="support">Nenhuma cobrança repetida encontrada ainda. O app reconhece a partir de três cobranças parecidas em intervalo regular.</p>
      ) : (
        <div className="subs-head">
          <p className="number-md">
            <M v={monthly} />
            <span className="muted"> por mês</span>
          </p>
          <p className="support">
            <M v={monthly * 12n} /> por ano em {active.length === 1 ? "1 cobrança" : `${active.length} cobranças`}
            {raised.length > 0 && <>, {raised.length === 1 ? "1 subiu de preço" : `${raised.length} subiram de preço`}</>}.
          </p>
        </div>
      )}
      <ul className="kv subs-list">
        {active.map((s) => (
          <SubRow key={s.key} d={d} s={s} />
        ))}
      </ul>
      {stopped.length > 0 && (
        <>
          <button className="link" onClick={() => setShowStopped((v) => !v)} aria-expanded={showStopped}>
            {showStopped ? "Esconder as que pararam" : `${stopped.length === 1 ? "1 parou" : `${stopped.length} pararam`} de cobrar`}
          </button>
          {showStopped && (
            <ul className="kv subs-list stopped">
              {stopped.map((s) => (
                <SubRow key={s.key} d={d} s={s} />
              ))}
            </ul>
          )}
        </>
      )}
      {incomes.length > 0 && (
        <>
          <h3 className="sub-h">Receitas que se repetem</h3>
          <ul className="kv">
            {incomes.map((r) => (
              <li key={r.key}>
                <span>
                  {recurrenceName(d, r.key, r.label)}
                  <small>
                    {r.period === "monthly" ? "mensal" : "semanal"}, próxima {dayMonth(r.nextDate)}
                    {d.confirmedRecurrences.has(r.key) ? ", confirmada" : ", a confirmar"}
                  </small>
                </span>
                <M v={r.expected} signed />
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}

function SubRow({ d, s }: { d: Dashboard; s: Subscription }) {
  return (
    <li className={s.increase ? "raised" : ""}>
      <span>
        {recurrenceName(d, s.key, s.label)}
        <small>
          {s.active ? (
            <>
              {s.period === "monthly" ? "mensal" : "semanal"}, próxima {dayMonth(s.nextDate)}, <M v={s.yearly} /> por ano
            </>
          ) : (
            <>
              última em {dayMonth(s.lastDate)} de {s.lastDate.slice(0, 4)}
            </>
          )}
          {s.increase && (
            <em className="tag-up">
              {" "}
              subiu de <M v={s.increase.from} /> para <M v={s.increase.to} /> em {dayMonth(s.increase.since)}
            </em>
          )}
        </small>
      </span>
      <M v={s.amount} />
    </li>
  );
}
