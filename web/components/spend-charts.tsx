import { useId, type ReactNode } from "react";
import type { Cents } from "../../src/domain/money";
import { compact } from "../format";
import { usePrivacy } from "../privacy";
import { useSize } from "../useSize";

const n = (v: Cents) => Number(v) / 100;

/** Cor de cada categoria pela posição no ranking do mês; da nona em diante, cinza. */
const CAT_COLORS = ["#3b82f6", "#8b5cf6", "#14b8a6", "#f59e0b", "#f43f5e", "#0ea5e9", "#84cc16", "#f97316"];
export const catColor = (rank: number) => CAT_COLORS[rank] ?? "var(--bar)";

/** Barra única dividida pela parte de cada categoria, como uma régua do mês. */
export function SegBar({ parts }: { parts: { key: string; label: string; share: number }[] }) {
  return (
    <div className="segbar" role="img" aria-label={parts.map((p) => `${p.label} ${Math.round(p.share)}%`).join(", ")}>
      {parts
        .filter((p) => p.share > 0)
        .map((p, i) => (
          <i key={p.key} title={`${p.label}: ${Math.round(p.share)}%`} style={{ flexGrow: p.share, background: catColor(i), animationDelay: `${i * 40}ms` }} />
        ))}
    </div>
  );
}

/**
 * Gasto acumulado do mês, dia a dia, contra o mês anterior. A linha do mês passado é cinza e
 * tracejada: serve de régua, não compete com a do mês atual.
 */
export function MonthCurve({ current, previous, daysInMonth, label }: { current: Cents[]; previous: Cents[]; daysInMonth: number; label: string }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const { hidden } = usePrivacy();
  const id = useId().replace(/:/g, "");
  const days = Math.max(daysInMonth, previous.length);
  const max = Math.max(1, ...current.map(n), ...previous.map(n)) * 1.1;
  const L = 0,
    R = 0,
    T = 10,
    B = 20;
  const x = (i: number) => L + (i / Math.max(1, days - 1)) * (w - L - R);
  const y = (v: number) => h - B - (v / max) * (h - B - T);
  const line = (vs: Cents[]) => vs.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(n(v)).toFixed(1)}`).join("");
  const cur = line(current);
  const area = current.length ? `${cur}L${x(current.length - 1)},${h - B}L${x(0)},${h - B}Z` : "";
  const last = current.length - 1;
  return (
    <div className="curve" ref={ref} role="img" aria-label={label}>
      {w > 0 && (
        <svg width={w} height={h}>
          <defs>
            <pattern id={`dots-${id}`} width={5} height={5} patternUnits="userSpaceOnUse">
              <circle cx={1.5} cy={1.5} r={0.9} className="curve-dots" />
            </pattern>
            <linearGradient id={`fade-${id}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--accent)" stopOpacity={0.28} />
              <stop offset="1" stopColor="var(--accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <line x1={0} x2={w} y1={h - B} y2={h - B} className="axis" />
          <path d={line(previous)} className="curve-prev" />
          <path d={area} fill={`url(#fade-${id})`} />
          <path d={area} fill={`url(#dots-${id})`} />
          <path d={cur} className="curve-cur" />
          {last >= 0 && <circle cx={x(last)} cy={y(n(current[last]!))} r={4} className="curve-dot" />}
          {[1, 10, 20, days].map((dd) => (
            <text key={dd} x={x(dd - 1)} y={h - 4} className="tick" textAnchor={dd === 1 ? "start" : dd === days ? "end" : "middle"}>
              {dd}
            </text>
          ))}
          {!hidden && previous.length > 0 && w > 260 && (
            <text x={w} y={Math.max(T + 10, y(n(previous.at(-1)!)) - 8)} className="tick" textAnchor="end">
              {compact(previous.at(-1)!)}
            </text>
          )}
        </svg>
      )}
    </div>
  );
}

export interface Column {
  key: string;
  label: string;
  value: Cents;
  /** Destaque: a coluna escolhida ou a maior, conforme a tela. */
  on?: boolean;
  title?: string;
}

/**
 * Colunas em HTML. Cada coluna tem um trilho de fundo da altura toda, para a barra ser lida contra o
 * máximo. A destacada ganha cor e o valor numa etiqueta; uma linha tracejada opcional marca a média.
 */
export function Columns({
  items,
  onPick,
  height = 140,
  valueOnAll = false,
  avg,
  avgLabel = "média",
}: {
  items: Column[];
  onPick?: (key: string) => void;
  height?: number;
  valueOnAll?: boolean;
  avg?: Cents;
  avgLabel?: string;
}) {
  const { hidden } = usePrivacy();
  const max = Math.max(1, ...items.map((i) => n(i.value))) * 1.12;
  const avgPct = avg !== undefined && avg > 0n ? (n(avg) / max) * 100 : null;
  // Muitas colunas no celular: "3,1 mil" não cabe em cada coluna. Lá todas mostram só o número em
  // mil ("3,1") e a legenda diz a unidade.
  const many = items.length > 7;
  const inThousands = (v: Cents) => (Number(v) / 100_000).toLocaleString("pt-BR", { maximumFractionDigits: Number(v) >= 1_000_000 ? 0 : 1 });
  const chart = (
    <div className={many ? "cols many" : "cols"} style={{ ["--h" as string]: `${height}px` }}>
      {avgPct !== null && <span className="cols-avg" style={{ bottom: `calc(var(--label-h) + ${avgPct / 100} * var(--h))` }} />}
      {items.map((c, i) => {
        const pct = Math.max(c.value > 0n ? 2 : 0, (n(c.value) / max) * 100);
        const body: ReactNode = (
          <>
            <span className="col-plot">
              <span className="col-bar" style={{ height: `${pct}%`, animationDelay: `${i * 25}ms` }}>
                {(c.on || valueOnAll) && !hidden && c.value > 0n && (
                  <span className="col-val">
                    <span className="v-full">{compact(c.value).replace("R$ ", "")}</span>
                    {many && <span className="v-short">{inThousands(c.value)}</span>}
                  </span>
                )}
              </span>
            </span>
            <span className="col-label">{c.label}</span>
          </>
        );
        const title = hidden ? c.label : (c.title ?? `${c.label}: ${compact(c.value)}`);
        return onPick ? (
          <button key={c.key} className={c.on ? "col on" : "col"} aria-pressed={!!c.on} onClick={() => onPick(c.key)} title={title}>
            {body}
          </button>
        ) : (
          <div key={c.key} className={c.on ? "col on" : "col"} title={title}>
            {body}
          </div>
        );
      })}
    </div>
  );
  if (avgPct === null) return chart;
  return (
    <div className="cols-wrap">
      {chart}
      <p className="cols-key">
        <i aria-hidden="true" /> {avgLabel}
        {!hidden && <b>{compact(avg!)}</b>}
        {many && !hidden && valueOnAll && <span className="v-unit">valores das colunas em mil reais</span>}
      </p>
    </div>
  );
}

export interface BridgeStep {
  key: string;
  label: string;
  /** Total (início, fim) ou variação (entrada positiva, saída negativa). */
  value: Cents;
  total?: boolean;
}

/**
 * Ponte do caixa: começa no saldo herdado, sobe com as entradas, desce com as saídas e termina no
 * saldo de agora. Cada barra flutua do ponto onde a anterior parou, então dá para ver de onde veio e
 * para onde foi o dinheiro sem somar de cabeça.
 */
export function Bridge({ steps, height = 190 }: { steps: BridgeStep[]; height?: number }) {
  const { hidden } = usePrivacy();
  let run = 0;
  const spans = steps.map((s) => {
    const v = n(s.value);
    if (s.total) {
      run = v;
      return { s, from: 0, to: v };
    }
    const from = run;
    run += v;
    return { s, from, to: run };
  });
  const lo = Math.min(0, ...spans.flatMap((x) => [x.from, x.to]));
  const hi = Math.max(1, ...spans.flatMap((x) => [x.from, x.to]));
  const y = (v: number) => ((hi - v) / (hi - lo)) * 100;
  return (
    <div
      className="bridge"
      style={{ ["--h" as string]: `${height}px` }}
      role="img"
      aria-label={hidden ? "Ponte do caixa" : steps.map((s) => `${s.label} ${compact(s.value)}`).join(", ")}
    >
      {spans.map(({ s, from, to }, i) => {
        const top = y(Math.max(from, to));
        const size = Math.max(0.8, Math.abs(y(from) - y(to)));
        const tone = s.total ? "total" : s.value >= 0n ? "up" : "down";
        return (
          <div key={s.key} className={`br ${tone}`} title={hidden ? s.label : `${s.label}: ${compact(s.value)}`}>
            <span className="br-plot">
              {lo < 0 && <i className="br-zero" style={{ top: `${y(0)}%` }} />}
              <span className="br-bar" style={{ top: `${top}%`, height: `${size}%`, animationDelay: `${i * 50}ms` }}>
                {!hidden && (
                  <span className="br-val">
                    {s.total ? "" : s.value >= 0n ? "+" : "-"}
                    {compact(s.value < 0n && !s.total ? -s.value : s.value).replace("R$ ", "")}
                  </span>
                )}
              </span>
              {i < spans.length - 1 && <i className="br-link" style={{ top: `${y(to)}%` }} />}
            </span>
            <span className="br-label">{s.label}</span>
          </div>
        );
      })}
    </div>
  );
}
