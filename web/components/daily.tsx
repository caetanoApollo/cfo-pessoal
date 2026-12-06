import type { DailyAllowance } from "../../src/engines/daily";
import type { Cents } from "../../src/domain/money";
import { compact, dayMonth, weekday } from "../format";
import { usePrivacy } from "../privacy";

const n = (v: Cents) => Number(v) / 100;

/**
 * Últimos 7 dias lidos contra a linha do valor diário. Dia acima da linha ganha cor e o valor
 * escrito em cima, para não depender só da cor.
 */
export function WeekStrip({ d }: { d: DailyAllowance }) {
  const { hidden } = usePrivacy();
  const limit = d.perDay > 0n ? d.perDay : 0n;
  const max = Math.max(n(limit), ...d.lastDays.map((x) => n(x.spent)), 1) * 1.15;
  const limitPct = (n(limit) / max) * 100;
  const over = d.lastDays.filter((x) => x.spent > limit).length;
  return (
    <figure className="week">
      <figcaption>
        <span>Últimos 7 dias</span>
        <span className="week-key">
          <i /> valor por dia
        </span>
      </figcaption>
      <div className="week-cols" role="img" aria-label={`Gasto dos últimos 7 dias: ${over} acima do valor por dia`}>
        <i className="week-limit" style={{ bottom: `${limitPct}%` }} />
        {d.lastDays.map((x, i) => {
          const isOver = x.spent > limit;
          return (
            <div key={x.date} className="week-col" title={hidden ? undefined : `${dayMonth(x.date)}: ${compact(x.spent)}`}>
              {isOver && !hidden && <span className="week-val">{compact(x.spent).replace("R$ ", "")}</span>}
              <span className={isOver ? "week-bar over" : "week-bar"} style={{ height: `${Math.max(x.spent > 0n ? 4 : 0, (n(x.spent) / max) * 100)}%`, animationDelay: `${i * 35}ms` }} />
            </div>
          );
        })}
      </div>
      <div className="week-days" aria-hidden="true">
        {d.lastDays.map((x) => (
          <span key={x.date}>{weekday(x.date)}</span>
        ))}
      </div>
    </figure>
  );
}
