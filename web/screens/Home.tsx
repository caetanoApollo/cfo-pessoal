import { useMemo } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { monthToDate, previousMonth } from "../../src/engines/analysis";
import { categoryLabel } from "../../src/ledger/categories";
import { WeekStrip } from "../components/daily";
import { WeeklyCard } from "../components/WeeklyCard";
import { MonthCurve } from "../components/spend-charts";
import { day, dayMonth, weekday } from "../format";
import { M } from "../privacy";
import { prettyLabel } from "../text";
import { useSpend } from "../useSpend";
import type { Route } from "../App";

const MONTH_NAME = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const WEEKDAY_NAME = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const monthName = (m: string) => MONTH_NAME[Number(m.slice(5, 7)) - 1]!;
const greeting = () => {
  const h = new Date().getHours();
  return h < 5 ? "Boa noite" : h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
};

/*
 * Primeira tela, sem rolar: quanto dá para gastar hoje, como vai o mês e o que saiu por último.
 * Abaixo: agenda, saldos e pendências. Cor só no número que pede decisão e no que passou do limite.
 */
export function Home({ d, go }: { d: Dashboard; go: (r: Route, hash?: string) => void }) {
  const daily = d.daily;
  const { entries, titles, asOf } = useSpend(d);
  const mtd = useMemo(() => monthToDate(entries, asOf), [entries, asOf]);
  const month = asOf.slice(0, 7);
  const prevName = monthName(previousMonth(month));
  const diff = mtd.current - mtd.previousSamePoint;

  const relief = d.built.input.scheduled.filter((s) => s.certain && s.amount > 0n && s.date > daily.bindingDate).sort((a, b) => a.date.localeCompare(b.date))[0];
  const short = daily.perDay <= 0n;
  // Gastou mais que o valor do dia: mostra zero e diz quanto passou, em vez de um número negativo.
  const over = !short && daily.leftToday < 0n;
  const gap = daily.perDay - daily.usualPerDay;
  const usualPct = daily.perDay > 0n ? Math.min(100, (Number(daily.usualPerDay) / Number(daily.perDay)) * 100) : 100;

  const latest = d.txs
    // Aplicação e transferência entre contas suas não são movimento de verdade: ficam em Transações.
    .filter((t) => !t.removedAt && t.kind !== "investment_move" && t.kind !== "transfer_internal")
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
    .slice(0, 7);
  const today = new Date(`${d.data.today}T12:00:00Z`);

  return (
    <div className="page">
      <header className="page-head">
        <h1>{greeting()}</h1>
        <p className="label">
          {WEEKDAY_NAME[today.getUTCDay()]}, {today.getUTCDate()} de {monthName(d.data.today)}
        </p>
      </header>

      <div className="home-grid">
        <section className="card today" aria-labelledby="today-h">
          <h2 id="today-h" className="label">
            Hoje você pode gastar
          </h2>
          <p className={`number-xl ${short || over ? "bad" : "accent"}`}>
            <M v={short || over ? 0n : daily.leftToday} animate />
          </p>
          <p className="support">
            {short ? (
              <>
                O saldo até {dayMonth(daily.bindingDate)} já não cobre a reserva. Segure o que não for essencial
                {relief ? (
                  <>
                    {" "}
                    até {dayMonth(relief.date)}, quando entram <M v={relief.amount} />
                  </>
                ) : (
                  ""
                )}
                .
              </>
            ) : daily.bindingDays >= daily.horizonDays ? (
              <>Por dia, nos próximos {daily.horizonDays} dias, sem encostar na reserva.</>
            ) : (
              <>
                Por dia até {dayMonth(daily.bindingDate)}
                {relief ? (
                  <>
                    . Em {dayMonth(relief.date)} entram <M v={relief.amount} /> e esse valor sobe
                  </>
                ) : (
                  ""
                )}
                .
              </>
            )}
            {over ? (
              <>
                {" "}
                Hoje já saíram <M v={daily.spentToday} />, <M v={-daily.leftToday} /> acima dos <M v={daily.perDay} /> do dia. O excesso sai dos próximos dias.
              </>
            ) : (
              daily.spentToday > 0n && (
                <>
                  {" "}
                  Hoje já saíram <M v={daily.spentToday} />.
                </>
              )
            )}
          </p>

          <div className="pace">
            <div className="pace-head">
              <span>Sua média dos últimos 30 dias</span>
              <b>
                <M v={daily.usualPerDay} />
                /dia
              </b>
            </div>
            <div className="meter" role="img" aria-label={`Sua média é ${Math.round(usualPct)}% do valor por dia`}>
              <i className={gap >= 0n ? "" : "over"} style={{ ["--w" as string]: `${usualPct}%` }} />
            </div>
            <p className={`pace-verdict ${gap >= 0n ? "ok" : "bad"}`}>
              {gap >= 0n ? (
                <>
                  Cabe, com <M v={gap} /> de folga por dia.
                </>
              ) : (
                <>
                  Passa <M v={-gap} /> por dia do limite.
                </>
              )}
            </p>
          </div>

          <WeekStrip d={daily} />
        </section>

        <section className="card month" aria-labelledby="month-h">
          <div className="card-head">
            <h2 id="month-h" className="label">
              Gasto de {monthName(month)}
            </h2>
            <button className="btn-link" onClick={() => go("analise")}>
              Análise
            </button>
          </div>
          <div className="hero-row">
            <p className="number-lg">
              <M v={mtd.current} animate />
            </p>
            {mtd.previousSamePoint > 0n && (
              <span className={`pill ${diff > 0n ? "bad" : "good"}`}>
                {diff > 0n ? "↑" : "↓"} {Math.abs(Math.round((Number(diff) / Number(mtd.previousSamePoint)) * 100))}%
              </span>
            )}
          </div>
          <p className="support">
            {mtd.previousSamePoint === 0n && mtd.current === 0n ? (
              <>Nenhum gasto registrado ainda.</>
            ) : (
              <>
                <span className={diff > 0n ? "bad" : "good"}>
                  <M v={diff < 0n ? -diff : diff} /> {diff > 0n ? "a mais" : "a menos"}
                </span>{" "}
                que até o dia {mtd.day} de {prevName}. {prevName[0]!.toUpperCase() + prevName.slice(1)} fechou em <M v={mtd.previousFull} />.
              </>
            )}
          </p>
          <MonthCurve
            current={mtd.currentCurve}
            previous={mtd.previousCurve}
            daysInMonth={mtd.daysInMonth}
            label={`Gasto acumulado de ${monthName(month)} contra ${prevName}`}
          />
          <div className="curve-key">
            <span>
              <i className="k-cur" />
              {monthName(month)}
            </span>
            <span>
              <i className="k-prev" />
              {prevName}
            </span>
          </div>
        </section>

        <section className="card latest" aria-labelledby="latest-h">
          <div className="card-head">
            <h2 id="latest-h" className="label">
              Últimas transações
            </h2>
            <button className="btn-link" onClick={() => go("transacoes")}>
              Ver todas
            </button>
          </div>
          <ul className="mini-tx">
            {latest.map((t) => (
              <li key={t.id}>
                <span className="mini-main">
                  <span className="mini-title">{titles.get(t.id)}</span>
                  <span className="mini-meta">
                    {dayMonth(t.date)} · {t.kind === "expense" || t.kind === "refund" ? categoryLabel(t.categoryId) : d.accountNames[t.accountId]}
                  </span>
                </span>
                <M v={t.amount} signed className={t.amount < 0n ? "out" : "in"} />
              </li>
            ))}
          </ul>
        </section>
      </div>

      <WeeklyCard d={d} />

      <div className="home-more">
        <section className="card" aria-labelledby="agenda-h">
          <h2 id="agenda-h">Próximos 15 dias</h2>
          {d.upcoming.length === 0 && <p className="support">Nada agendado para os próximos 15 dias.</p>}
          <ul className="agenda">
            {d.upcoming.map((u) => (
              <li key={u.id}>
                <span className="when">
                  <b>{day(u.date)}</b>
                  <small>{weekday(u.date)}</small>
                </span>
                <span className="what">{prettyLabel(u.label)}</span>
                <M v={u.amount} signed className={u.amount < 0n ? "out" : "in"} />
              </li>
            ))}
          </ul>
          <p className="support">
            Saldo mais baixo do período: <M v={d.lowest15.balance} /> em {dayMonth(d.lowest15.date)}, já com o gasto do dia a dia.
          </p>
        </section>

        <div className="col-stack">
          <section className="card" aria-labelledby="money-h">
            <h2 id="money-h">Onde está o dinheiro</h2>
            <ul className="holdings">
              {d.data.accounts.map((a) => (
                <li key={a.id}>
                  <span>{d.accountNames[a.id]}</span>
                  <M v={d.balances[a.id] ?? 0n} className={(d.balances[a.id] ?? 0n) < 0n ? "out" : ""} />
                </li>
              ))}
              <li className="total-row">
                <span>Patrimônio líquido</span>
                <button className="btn-link inline" onClick={() => go("patrimonio")}>
                  <M v={d.worth.net} />
                </button>
              </li>
            </ul>
          </section>

          {d.pending.length > 0 && (
            <section className="card" aria-labelledby="todo-h">
              <h2 id="todo-h">Para revisar</h2>
              <ul className="todo">
                {d.pending.map((p) => (
                  <li key={p.id}>
                    <b>{p.title}</b>
                    <span>{p.detail}</span>
                    <button className="btn-link" onClick={() => go("transacoes", "revisar")}>
                      Revisar
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      <p className="fine">
        Gasto do mês contado pela data da compra, já descontados os estornos. Fatura, transferência entre suas contas e aplicação não contam como gasto.
      </p>
    </div>
  );
}
