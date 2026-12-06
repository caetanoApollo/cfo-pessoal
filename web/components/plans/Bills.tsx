import type { Dashboard } from "../../../src/demo/pipeline";
import { pct, dayMonth } from "../../format";
import { M } from "../../privacy";
import { prettyLabel } from "../../text";

/**
 * Próximas faturas de cada cartão: a aberta (compras até hoje), as fechadas a pagar e as parcelas
 * que já estão marcadas para os meses seguintes. Alerta quando a próxima passa da média em 20%.
 */
export function Bills({ d }: { d: Dashboard }) {
  const timelines = d.billTimelines.filter((t) => t.months.some((m) => m.total > 0n));
  if (timelines.length === 0)
    return (
      <article className="card">
        <h2>Faturas</h2>
        <p className="support">Nenhum cartão com fatura ou parcela futura.</p>
      </article>
    );
  return (
    <>
      {timelines.map((t) => {
        const max = t.months.reduce((m, x) => (x.total > m ? x.total : m), t.average ?? 1n) || 1n;
        const inst = d.data.futureInstallments.filter((i) => i.accountId === t.accountId);
        return (
          <article key={t.accountId} className="card bills" aria-label={`Faturas do ${d.accountNames[t.accountId]}`}>
            <h2>Faturas do {d.accountNames[t.accountId]}</h2>
            {t.alert && (
              <p className="alert-line" role="status">
                A fatura de {dayMonth(t.alert.dueDate)} está em <M v={t.alert.total} />, <M v={t.alert.overBy} /> acima da média das últimas.
              </p>
            )}
            <ol className="bill-line">
              {t.months
                .filter((m, i) => i === 0 || m.total > 0n)
                .map((m) => (
                  <li key={m.dueDate} className={m.source}>
                    <span className="bill-date">
                      <b>{dayMonth(m.dueDate)}</b>
                      <small>{m.source === "closed" ? "fechada" : m.source === "open" ? "aberta" : "parcelas"}</small>
                    </span>
                    <span className="bill-bar" aria-hidden="true">
                      <i className="cur" style={{ width: `${pct(m.current, max)}%` }} />
                      <i className="inst" style={{ width: `${pct(m.installments, max)}%` }} />
                      {t.average !== null && <b className="bill-avg" style={{ left: `${Math.min(100, pct(t.average, max))}%` }} />}
                    </span>
                    <M v={m.total} className="bill-total" />
                  </li>
                ))}
            </ol>
            <p className="cols-key">
              <span>
                <i className="sw cur" /> compras e faturas
              </span>
              <span>
                <i className="sw inst" /> parcelas já marcadas
              </span>
              {t.average !== null && (
                <span>
                  <i className="sw avg" /> média <b>{<M v={t.average} />}</b>
                </span>
              )}
            </p>
            {inst.length > 0 && (
              <details className="inst-detail">
                <summary>{inst.length === 1 ? "1 parcela futura" : `${inst.length} parcelas futuras`}</summary>
                <ul className="kv">
                  {inst.map((i) => (
                    <li key={i.id}>
                      <span>
                        {prettyLabel(i.label)}
                        <small>fatura de {dayMonth(i.date)}</small>
                      </span>
                      <M v={-i.amount} />
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </article>
        );
      })}
    </>
  );
}
