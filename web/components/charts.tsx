import { useId, useState, type PointerEvent } from "react";
import type { Cents } from "../../src/domain/money";
import type { ISODate } from "../../src/domain/dates";
import type { Projection, ProjectionDay } from "../../src/engines/projection";
import { brl, compact, dayMonth, monthShort } from "../format";
import { usePrivacy } from "../privacy";
import { useSize } from "../useSize";

const n = (v: Cents) => Number(v) / 100;

function scale(d0: number, d1: number, r0: number, r1: number) {
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (v: number) => r0 + (v - d0) * k;
}

function path(points: [number, number][]) {
  return points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
}

/**
 * Curva suave que não inventa picos: cúbica monótona (Fritsch-Carlson). Entre dois pontos a curva
 * nunca passa acima do maior nem abaixo do menor, então o desenho não mente sobre o valor.
 */
function smooth(p: [number, number][]) {
  if (p.length < 3) return path(p);
  const m = p.length;
  const dx = p.slice(1).map((q, i) => q[0] - p[i]![0]);
  const s = p.slice(1).map((q, i) => (q[1] - p[i]![1]) / (dx[i] || 1));
  const t: number[] = [s[0]!];
  for (let i = 1; i < m - 1; i++) t.push(s[i - 1]! * s[i]! <= 0 ? 0 : (3 * (dx[i - 1]! + dx[i]!)) / ((2 * dx[i]! + dx[i - 1]!) / s[i - 1]! + (dx[i]! + 2 * dx[i - 1]!) / s[i]!));
  t.push(s[m - 2]!);
  let d = `M${p[0]![0].toFixed(1)},${p[0]![1].toFixed(1)}`;
  for (let i = 0; i < m - 1; i++) {
    const h = dx[i]! / 3;
    d += `C${(p[i]![0] + h).toFixed(1)},${(p[i]![1] + t[i]! * h).toFixed(1)} ${(p[i + 1]![0] - h).toFixed(1)},${(p[i + 1]![1] - t[i + 1]! * h).toFixed(1)} ${p[i + 1]![0].toFixed(1)},${p[i + 1]![1].toFixed(1)}`;
  }
  return d;
}

/** Passo "redondo" do eixo para caber de 3 a 6 linhas. */
function niceStep(max: number) {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
  const k = raw / pow;
  return (k <= 1 ? 1 : k <= 2 ? 2 : k <= 2.5 ? 2.5 : k <= 5 ? 5 : 10) * pow;
}
const axisLabel = (t: number) =>
  t === 0 ? "0" : Math.abs(t) >= 1000 ? `${(t / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : t.toLocaleString("pt-BR");

/** Índice do ponto mais perto do ponteiro, no eixo x. */
function useHover(count: number, x0: number, x1: number) {
  const [i, setI] = useState<number | null>(null);
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = Math.round(((e.clientX - r.left - x0) / Math.max(1, x1 - x0)) * (count - 1));
    setI(k < 0 || k > count - 1 ? null : k);
  };
  return { i, bind: { onPointerMove: onMove, onPointerDown: onMove, onPointerLeave: () => setI(null) } };
}

/** Rótulo em HTML sobre o gráfico: texto nítido, com fundo de vidro, sem contorno pintado na letra. */
function Tip({ x, y, w, children, align = "auto" }: { x: number; y: number; w: number; children: React.ReactNode; align?: "auto" | "left" | "right" }) {
  const side = align === "auto" ? (x > w * 0.62 ? "left" : "right") : align;
  return (
    <div className={`chart-tip ${side}`} style={{ left: x, top: y }}>
      {children}
    </div>
  );
}

/**
 * Caminho do saldo nos próximos 30 dias, com a reserva como chão e o Livre como colchete entre o
 * ponto mais baixo e a reserva. A escala vertical é a do trecho até o ponto mais baixo: uma entrada
 * grande depois dele sai pelo topo, cortada, com o valor anotado, em vez de achatar o que importa.
 */
export function BalancePath({ days, reserve, lowest, free }: { days: ProjectionDay[]; reserve: Cents; lowest: { date: ISODate; balance: Cents }; free: Cents }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const { hidden } = usePrivacy();
  const gid = useId().replace(/:/g, "");
  const L = 2, R = w < 420 ? 4 : 64, T = 22, B = 24;
  const li = Math.max(0, days.findIndex((d) => d.date === lowest.date));
  const before = days.slice(0, li + 1).map((d) => n(d.balance));
  const full = Math.max(...days.map((d) => n(d.balance)), n(reserve));
  const capped = Math.max(...before, n(reserve)) * 1.35;
  const maxV = full <= capped * 1.15 ? full * 1.08 : capped;
  const x = scale(0, days.length - 1, L, w - R);
  const y = scale(0, maxV, h - B, T);
  const pts = days.map((d, i) => [x(i), Math.max(T - 6, y(n(d.balance)))] as [number, number]);
  const line = smooth(pts);
  const area = `${line}L${x(days.length - 1)},${h - B}L${x(0)},${h - B}Z`;
  const yr = y(n(reserve));
  const yl = y(n(lowest.balance));
  const bx = x(li);
  const labelLeft = bx > w * 0.6;
  const bad = free < 0n;
  const hover = useHover(days.length, L, w - R);
  // Primeira entrada que fura o topo: vira anotação.
  const jump = days.findIndex((d, i) => i > 0 && n(d.balance) > maxV && d.scheduledNet > 0n);
  const hd = hover.i !== null ? days[hover.i]! : null;
  return (
    <div className="fig path-fig" ref={ref} role="img" aria-label={`Saldo previsto para 30 dias. Ponto mais baixo em ${dayMonth(lowest.date)}, acima da reserva.`}>
      {w > 0 && (
        <svg width={w} height={h} {...hover.bind}>
          <defs>
            <clipPath id={`${gid}c`}>
              <rect x={0} y={T - 6} width={w} height={h} />
            </clipPath>
            <linearGradient id={`${gid}g`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className="grad-top" />
              <stop offset="1" className="grad-bottom" />
            </linearGradient>
          </defs>
          <rect x={L} y={yr} width={w - R - L} height={h - B - yr} className="bp-floor" />
          <g clipPath={`url(#${gid}c)`}>
            <path d={area} fill={`url(#${gid}g)`} />
            <path d={line} className="bp-line" />
          </g>
          <line x1={L} x2={w - R} y1={yr} y2={yr} className="bp-reserve" />
          {w >= 420 && (
            <text x={w - R + 8} y={yr + 4} className="bp-label">
              Reserva
            </text>
          )}
          <line x1={bx} x2={bx} y1={Math.min(yl, yr)} y2={Math.max(yl, yr)} className={bad ? "bp-bracket bad" : "bp-bracket"} />
          <circle cx={bx} cy={yl} r={4.5} className="bp-dot" />
          <text x={labelLeft ? bx - 10 : bx + 10} y={(yl + yr) / 2 + 4} textAnchor={labelLeft ? "end" : "start"} className="bp-label strong">
            {hidden ? "Livre" : `Livre ${compact(free)}`}
          </text>
          {jump > 0 && (
            <text x={x(jump) + 8} y={T + 20} className="bp-label">
              {hidden ? `entrada em ${dayMonth(days[jump]!.date)}` : `+${compact(days[jump]!.scheduledNet)} em ${dayMonth(days[jump]!.date)}`}
            </text>
          )}
          <text x={L} y={h - 6} className="bp-tick">
            hoje
          </text>
          {li > 2 && li < days.length - 3 && (
            <text x={bx} y={h - 6} textAnchor="middle" className="bp-tick">
              {dayMonth(lowest.date)}
            </text>
          )}
          <text x={w - R} y={h - 6} textAnchor="end" className="bp-tick">
            {dayMonth(days.at(-1)!.date)}
          </text>
          {hover.i !== null && (
            <g className="hover-mark">
              <line x1={x(hover.i)} x2={x(hover.i)} y1={T - 6} y2={h - B} />
              <circle cx={x(hover.i)} cy={pts[hover.i]![1]} r={4} />
            </g>
          )}
        </svg>
      )}
      {hd && hover.i !== null && (
        <Tip x={x(hover.i)} y={T - 6} w={w}>
          <span className="tip-date">{dayMonth(hd.date)}</span>
          <b>{hidden ? "R$ ••••" : brl(hd.balance)}</b>
        </Tip>
      )}
    </div>
  );
}

/** Projeção de 90 dias: faixa entre conservador e otimista, linha realista, reserva tracejada. */
export function ProjectionChart({ scenarios, reserve }: { scenarios: Record<"conservative" | "realistic" | "optimistic", Projection>; reserve: Cents }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const { hidden } = usePrivacy();
  const gid = useId().replace(/:/g, "");
  const cons = scenarios.conservative.days;
  const real = scenarios.realistic.days;
  const opt = scenarios.optimistic.days;
  const L = hidden ? 8 : 52, R = 12, T = 12, B = 28;
  const top = Math.max(...opt.map((d) => n(d.balance)), ...real.map((d) => n(d.balance)), n(reserve), 0);
  // O saldo pode ficar negativo (cheque especial): o eixo desce abaixo de zero em vez de cortar a linha.
  const bottom = Math.min(...cons.map((d) => n(d.balance)), ...real.map((d) => n(d.balance)), 0);
  const step = niceStep(Math.max(top - bottom, 1));
  const maxV = Math.ceil((top + (top - bottom) * 0.04) / step) * step;
  const minV = bottom < 0 ? Math.floor((bottom - (top - bottom) * 0.04) / step) * step : 0;
  const x = scale(0, real.length - 1, L, w - R);
  const y = scale(minV, maxV, h - B, T);
  const y0 = y(0);
  const optPts = opt.map((d, i) => [x(i), y(n(d.balance))] as [number, number]);
  const consPts = cons.map((d, i) => [x(i), y(n(d.balance))] as [number, number]);
  const band = path([...optPts, ...consPts.reverse()]) + "Z";
  const realPts = real.map((d, i) => [x(i), y(n(d.balance))] as [number, number]);
  const ticks = Array.from({ length: Math.round((maxV - minV) / step) + 1 }, (_, i) => minV + i * step);
  const monthStarts = real.map((d, i) => [d.date, i] as const).filter(([d]) => d.endsWith("-01"));
  const yr = y(n(reserve));
  const hover = useHover(real.length, L, w - R);
  const hi = hover.i;
  return (
    <div className="fig" ref={ref} role="img" aria-label="Projeção de saldo em 90 dias por cenário">
      {w > 0 && (
        <svg width={w} height={h} {...hover.bind}>
          <defs>
            <linearGradient id={`${gid}g`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className="grad-top" />
              <stop offset="1" className="grad-bottom" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={w - R} y1={y(t)} y2={y(t)} className={t === 0 ? "axis" : "grid"} />
              {!hidden && (
                <text x={L - 10} y={y(t) + 4} textAnchor="end" className="tick">
                  {axisLabel(t)}
                </text>
              )}
            </g>
          ))}
          {minV < 0 && <rect x={L} y={y0} width={Math.max(0, w - R - L)} height={Math.max(0, h - B - y0)} className="neg-zone" />}
          <path d={band} className="sc-band" />
          <path d={`${path(realPts)}L${x(real.length - 1)},${y0}L${x(0)},${y0}Z`} fill={`url(#${gid}g)`} opacity={0.6} />
          <path d={path(realPts)} className="real" />
          <line x1={L} x2={w - R} y1={yr} y2={yr} className="reserve" />
          <text x={w - R} y={yr - 6} textAnchor="end" className="tick bad-ink">
            reserva mínima
          </text>
          {everyOther(monthStarts, w - L - R).map(([d, i]) => (
            <text key={d} x={x(i)} y={h - 8} textAnchor="middle" className="tick">
              {monthShort(d)}
            </text>
          ))}
          {hi !== null && (
            <g className="hover-mark">
              <line x1={x(hi)} x2={x(hi)} y1={T} y2={h - B} />
              <circle cx={x(hi)} cy={realPts[hi]![1]} r={4} />
            </g>
          )}
        </svg>
      )}
      {hi !== null && (
        <Tip x={x(hi)} y={T} w={w}>
          <span className="tip-date">{dayMonth(real[hi]!.date)}</span>
          {hidden ? (
            <b>R$ ••••</b>
          ) : (
            <>
              <b>{brl(real[hi]!.balance)}</b>
              <span className="tip-range">
                {compact(cons[hi]!.balance)} a {compact(opt[hi]!.balance)}
              </span>
            </>
          )}
        </Tip>
      )}
    </div>
  );
}

/** Curva de patrimônio líquido. O eixo começa em zero para não exagerar a variação. */
export function WorthChart({
  series,
  pointLabel = (d) => `semana até ${dayMonth(d)}`,
  deltaLabel = "na semana",
  ariaLabel = "Patrimônio líquido ao longo do tempo",
}: {
  series: { date: ISODate; net: Cents }[];
  pointLabel?: (d: ISODate) => string;
  deltaLabel?: string;
  ariaLabel?: string;
}) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const { hidden } = usePrivacy();
  const gid = useId().replace(/:/g, "");
  const L = hidden ? 8 : 52, R = 18, T = 70, B = 28;
  const top = Math.max(...series.map((d) => n(d.net)), 1);
  const step = niceStep(top);
  const maxV = Math.ceil((top * 1.05) / step) * step;
  const x = scale(0, series.length - 1, L, w - R);
  const y = scale(0, maxV, h - B, T);
  const pts = series.map((d, i) => [x(i), y(n(d.net))] as [number, number]);
  const line = smooth(pts);
  const ticks = Array.from({ length: Math.floor(maxV / step) + 1 }, (_, i) => i * step);
  const lastI = series.length - 1;
  const last = series[lastI]!;
  // Primeiro ponto de cada mês, exista ou não o dia 1 na série (a série pode ser semanal).
  const monthStarts = series.map((d, i) => [d.date, i] as const).filter(([d], i) => i > 0 && d.slice(0, 7) !== series[i - 1]!.date.slice(0, 7));
  const hover = useHover(series.length, L, w - R);
  const hi = hover.i;
  const shown = hi ?? lastI;
  const prev = shown > 0 ? series[shown - 1]!.net : null;
  const delta = prev === null ? null : series[shown]!.net - prev;
  return (
    <div className="fig" ref={ref} role="img" aria-label={ariaLabel}>
      {w > 0 && (
        <svg width={w} height={h} {...hover.bind}>
          <defs>
            <linearGradient id={`${gid}g`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className="grad-top" />
              <stop offset="1" className="grad-bottom" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={w - R} y1={y(t)} y2={y(t)} className={t === 0 ? "axis" : "grid"} />
              {!hidden && (
                <text x={L - 10} y={y(t) + 4} textAnchor="end" className="tick">
                  {axisLabel(t)}
                </text>
              )}
            </g>
          ))}
          <path d={`${line}L${x(lastI)},${h - B}L${x(0)},${h - B}Z`} fill={`url(#${gid}g)`} />
          <path d={line} className="real" />
          {everyOther(monthStarts, w - L - R).map(([d, i]) => (
            <text key={d} x={x(i)} y={h - 8} textAnchor="middle" className="tick">
              {monthShort(d)}
            </text>
          ))}
          {hi !== null && <line x1={x(hi)} x2={x(hi)} y1={T - 8} y2={h - B} className="hover-mark" />}
          <circle cx={x(shown)} cy={pts[shown]![1]} r={hi !== null ? 5 : 4.5} className="worth-dot" />
          {hi === null && <circle cx={x(lastI)} cy={pts[lastI]![1]} r={10} className="worth-halo" />}
        </svg>
      )}
      {w > 0 && (
        <Tip x={x(shown)} y={0} w={w} align={hi === null ? "left" : "auto"}>
          <span className="tip-date">{hi === null ? "hoje" : pointLabel(series[shown]!.date)}</span>
          <b>{hidden ? "R$ ••••" : compact(series[shown]!.net)}</b>
          {!hidden && delta !== null && delta !== 0n && (
            <span className={delta > 0n ? "tip-up" : "tip-down"}>
              {delta > 0n ? "+" : "-"}
              {compact(delta < 0n ? -delta : delta)} {deltaLabel}
            </span>
          )}
        </Tip>
      )}
      <span className="sr-only">{hidden ? "" : `Hoje: ${compact(last.net)}`}</span>
    </div>
  );
}

/** Rótulos de mês espaçados: num gráfico estreito (celular), pula meses para não encostarem. */
function everyOther<T>(list: readonly T[], width: number, minGap = 34): T[] {
  const k = Math.max(1, Math.ceil((list.length * minGap) / Math.max(width, 1)));
  return list.filter((_, i) => i % k === 0);
}
