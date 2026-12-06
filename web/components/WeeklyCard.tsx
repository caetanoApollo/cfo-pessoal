import { useEffect, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { categoryLabel } from "../../src/ledger/categories";
import { dayMonth, weekday } from "../format";
import { M, usePrivacy } from "../privacy";
import { prettyLabel } from "../text";
import { disableWeekly, enableWeekly, maybeNotifyWeekly, notificationsSupported, useWeekly, weeklyOn } from "../weekly";

/**
 * Resumo dos últimos 7 dias: quanto saiu contra a semana anterior, a maior categoria, a maior compra
 * e o que vence nos próximos 7 dias. O aviso semanal mostra o mesmo resumo como notificação.
 */
export function WeeklyCard({ d }: { d: Dashboard }) {
  const w = useWeekly(d);
  const { hidden } = usePrivacy();
  const [on, setOn] = useState(weeklyOn);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    maybeNotifyWeekly(w, hidden);
    // Só ao abrir a tela com dados novos; mudar a privacidade não dispara outro aviso.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w]);
  const diff = w.total - w.previous;

  return (
    <section className="card weekly" aria-labelledby="week-h">
      <div className="card-head">
        <h2 id="week-h">Sua semana</h2>
        {notificationsSupported() && (
          <button
            className="btn-quiet"
            aria-pressed={on}
            onClick={async () => {
              if (on) {
                disableWeekly();
                setOn(false);
                setMsg(null);
                return;
              }
              const r = await enableWeekly(w, hidden);
              setOn(r === "on");
              setMsg(
                r === "denied"
                  ? "O navegador bloqueou as notificações. Libere nas configurações do site."
                  : r === "on"
                    ? "Pronto: o resumo aparece toda segunda, quando o app for aberto."
                    : null,
              );
            }}
          >
            {on ? "Aviso semanal ligado" : "Avisar toda semana"}
          </button>
        )}
      </div>
      <div className="week-grid">
        <div>
          <p className="label">
            Saiu de {dayMonth(w.from)} a {dayMonth(w.to)}
          </p>
          <p className="number-lg">
            <M v={w.total} />
          </p>
          {w.previous > 0n && (
            <p className="support">
              <span className={diff > 0n ? "bad" : "good"}>
                <M v={diff < 0n ? -diff : diff} /> {diff > 0n ? "a mais" : "a menos"}
              </span>{" "}
              que nos 7 dias anteriores.
            </p>
          )}
        </div>
        <ul className="kv week-facts">
          {w.top && (
            <li>
              <span>
                Maior categoria
                <small>{categoryLabel(w.top.category)}</small>
              </span>
              <M v={w.top.total} />
            </li>
          )}
          {w.biggest && (
            <li>
              <span>
                Maior compra
                <small>
                  {w.biggest.who} · {dayMonth(w.biggest.date)}
                </small>
              </span>
              <M v={w.biggest.value} />
            </li>
          )}
          <li>
            <span>Compras</span>
            <b>{w.count}</b>
          </li>
        </ul>
        <div>
          <p className="label">Vence nos próximos 7 dias</p>
          {w.upcoming.length === 0 ? (
            <p className="support">Nada agendado.</p>
          ) : (
            <>
              <p className="number-md">
                <M v={w.upcomingTotal} />
              </p>
              <ul className="week-next">
                {w.upcoming.slice(0, 4).map((u) => (
                  <li key={u.id}>
                    <span>
                      {weekday(u.date)} {dayMonth(u.date)}
                    </span>
                    <span className="what">{prettyLabel(u.label)}</span>
                    <M v={-u.amount} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
      {msg && <p className="support">{msg}</p>}
    </section>
  );
}
