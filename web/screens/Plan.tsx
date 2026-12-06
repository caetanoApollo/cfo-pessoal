import { useMemo, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { PROJECTION_HORIZON } from "../../src/demo/pipeline";
import { SCENARIO_PERCENTILE, SEASONAL_REQUIRED_DAYS, type Scenario } from "../../src/engines/projection";
import { compareCashVsInstallments, simulate, type SimulationVerdict } from "../../src/engines/simulator";
import { addDays } from "../../src/domain/dates";
import { ProjectionChart } from "../components/charts";
import { Livre } from "../components/Livre";
import { dayMonth, parseBRLInput } from "../format";
import { M } from "../privacy";
import { Bills } from "../components/plans/Bills";
import { Budgets } from "../components/plans/Budgets";
import { Goals } from "../components/plans/Goals";
import { Receivables } from "../components/plans/Receivables";
import { Reserve } from "../components/plans/Reserve";
import { Subscriptions } from "../components/plans/Subscriptions";

const SC_LABEL: Record<Scenario, string> = {
  conservative: "Conservador",
  realistic: "Realista",
  optimistic: "Otimista",
};

export function Plan({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const s = d.scenarios;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Planejar</h1>
        <p className="lead">
          Em {PROJECTION_HORIZON} dias o saldo em conta termina entre <M v={s.conservative.days.at(-1)!.balance} /> e <M v={s.optimistic.days.at(-1)!.balance} />. O ponto
          mais baixo do cenário conservador é <M v={s.conservative.lowest.balance} /> em {dayMonth(s.conservative.lowest.date)}
          {s.conservative.lowest.balance >= d.data.reserve ? ", acima da reserva" : ", abaixo da reserva"}.
        </p>
      </header>

      <Livre d={d} />

      <Reserve d={d} live={live} reload={reload} defined={!d.data.warnings.some((w) => w.startsWith("Reserva mínima não definida"))} />

      <div className="two">
        <Goals d={d} live={live} reload={reload} />
        <Budgets d={d} live={live} reload={reload} />
      </div>

      <Receivables d={d} live={live} reload={reload} />

      <Simulator d={d} />

      <article className="card">
        <h2>Saldo nos próximos {PROJECTION_HORIZON} dias</h2>
        <div className="legend">
          <span>
            <i className="lg-band" />
            Faixa entre conservador e otimista
          </span>
          <span>
            <i className="lg-line" />
            Realista
          </span>
          <span>
            <i className="lg-res" />
            Reserva mínima
          </span>
        </div>
        <ProjectionChart scenarios={s} reserve={d.data.reserve} />
        <div className="scroll">
          <table className="num">
            <thead>
              <tr>
                <th>Cenário</th>
                <th className="r wide-only">Gasto variável</th>
                <th className="r">Menor saldo</th>
                <th className="r">Saldo final</th>
              </tr>
            </thead>
            <tbody>
              {(["conservative", "realistic", "optimistic"] as const).map((k) => (
                <tr key={k}>
                  <td>
                    {SC_LABEL[k]} <span className="muted">P{Math.round(SCENARIO_PERCENTILE[k] * 100)}</span>
                  </td>
                  <td className="r wide-only">
                    <M v={s[k].variableTotal} />
                  </td>
                  <td className="r">
                    <M v={s[k].lowest.balance} /> <small className="muted nw">{dayMonth(s[k].lowest.date)}</small>
                  </td>
                  <td className="r">
                    <M v={s[k].days.at(-1)!.balance} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="note">
          Gasto variável pelo percentil das somas de {PROJECTION_HORIZON} dias do seu histórico, sem assinaturas e parcelas, que já estão na agenda. O conservador ignora
          receitas não confirmadas.
        </p>
        <Accuracy d={d} />
      </article>

      <div className="two">
        <div className="col-stack">
          <Bills d={d} />
        </div>
        <Subscriptions d={d} />
      </div>
    </div>
  );
}

function Simulator({ d }: { d: Dashboard }) {
  const [amount, setAmount] = useState("5.000");
  const [date, setDate] = useState(addDays(d.data.today, 1));
  const [mode, setMode] = useState<"cash" | "installments">("cash");
  const [count, setCount] = useState(10);
  const [installment, setInstallment] = useState("");

  const cost = parseBRLInput(amount);
  const parcel = parseBRLInput(installment) ?? (cost ? (cost + BigInt(count) - 1n) / BigInt(count) : null);
  const minDate = d.data.today;
  const maxDate = addDays(d.data.today, PROJECTION_HORIZON);

  const result = useMemo(() => {
    if (!cost || cost <= 0n || date < minDate || date > maxDate) return null;
    const opts = { monthlyNetIncome: d.data.monthlyNetIncome ?? undefined };
    if (mode === "cash")
      return {
        main: simulate(d.built.input, [{ kind: "one_off", label: "Compra", date, amount: cost }], opts),
        extra: null as bigint | null,
      };
    if (!parcel || parcel <= 0n) return null;
    const cmp = compareCashVsInstallments(d.built.input, "Compra", date, cost, parcel, count, opts);
    return {
      main: cmp.installments,
      cash: cmp.cash,
      extra: cmp.extraCostOfInstallments,
    };
  }, [d, cost, parcel, date, mode, count, minDate, maxDate]);

  const reset = () => {
    setAmount("5.000");
    setDate(addDays(d.data.today, 1));
    setMode("cash");
    setCount(10);
    setInstallment("");
  };

  return (
    <article className="card sim">
      <div className="sim-form">
        <h2>Simulador de decisão</h2>
        <label htmlFor="sim-valor">Valor da compra</label>
        <div className="money-in">
          <span>R$</span>
          <input id="sim-valor" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <label htmlFor="sim-data">Data</label>
        <input id="sim-data" type="date" min={minDate} max={maxDate} value={date} onChange={(e) => setDate(e.target.value)} />
        <div className="seg" role="group" aria-label="Forma de pagamento">
          <button aria-pressed={mode === "cash"} onClick={() => setMode("cash")}>
            À vista
          </button>
          <button aria-pressed={mode === "installments"} onClick={() => setMode("installments")}>
            Parcelado
          </button>
        </div>
        {mode === "installments" && (
          <div className="row2">
            <div>
              <label htmlFor="sim-n">Parcelas</label>
              <input id="sim-n" type="number" min={2} max={24} value={count} onChange={(e) => setCount(Math.max(2, Math.min(24, Number(e.target.value) || 2)))} />
            </div>
            <div>
              <label htmlFor="sim-parcela">Valor da parcela</label>
              <input
                id="sim-parcela"
                inputMode="decimal"
                placeholder={parcel ? (Number(parcel) / 100).toFixed(2).replace(".", ",") : ""}
                value={installment}
                onChange={(e) => setInstallment(e.target.value)}
              />
            </div>
          </div>
        )}
        <button className="link" onClick={reset}>
          Restaurar exemplo
        </button>
      </div>

      <div className="sim-out" aria-live="polite">
        {!result ? (
          <p className="note">Informe um valor positivo e uma data entre hoje e {dayMonth(maxDate)}.</p>
        ) : (
          <Verdict v={result.main} cash={"cash" in result ? result.cash : undefined} extra={result.extra} />
        )}
      </div>
    </article>
  );
}

function Verdict({ v, cash, extra }: { v: SimulationVerdict; cash?: SimulationVerdict; extra: bigint | null }) {
  const ok = v.recommendation === "ok";
  return (
    <>
      <p className={ok ? "verdict ok" : "verdict wait"}>{ok ? "Cabe sem tocar na reserva" : "Aguardar"}</p>
      <ul className="kv">
        <li>
          <span>Folga sobre a reserva em {PROJECTION_HORIZON} dias</span>
          <span className="nw">
            <M v={v.freeBefore} /> → <M v={v.freeAfter} />
          </span>
        </li>
        <li>
          <span>
            Menor saldo projetado
            <small>em {dayMonth(v.lowestAfter.date)}</small>
          </span>
          <M v={v.lowestAfter.balance} />
        </li>
        {v.reserveViolated && (
          <li className="bad-row">
            <span>Falta para manter a reserva</span>
            <M v={v.shortfall} />
          </li>
        )}
        {v.earliestSafeDelayDays !== null && (
          <li>
            <span>Adiamento que resolve</span>
            <b>{v.earliestSafeDelayDays} dias</b>
          </li>
        )}
        {v.incomeDays !== null && (
          <li>
            <span>Custo em dias da sua renda líquida</span>
            <b>{v.incomeDays.toLocaleString("pt-BR")} dias</b>
          </li>
        )}
        {cash && extra !== null && (
          <li>
            <span>
              À vista, a folga ficaria em
              <small>
                {extra > 0n ? (
                  <>
                    parcelar custa <M v={extra} /> a mais
                  </>
                ) : (
                  "parcelado sem juros"
                )}
              </small>
            </span>
            <M v={cash.freeAfter} short />
          </li>
        )}
      </ul>
      {v.reserveViolated && v.earliestSafeDelayDays === null && (
        <p className="note">Nenhum adiamento dentro de {PROJECTION_HORIZON} dias resolve: o gasto previsto consome a folga até o fim do horizonte.</p>
      )}
    </>
  );
}

const pctOf = (r: number) => `${Math.round(Math.abs(r - 1) * 100)}%`;

/** Margem de erro medida no seu histórico e a sazonalidade, quando já há um ano de dados. */
function Accuracy({ d }: { d: Dashboard }) {
  const c = d.forecastCheck;
  const seasonal = d.scenarios.realistic.seasonal;
  const cal = d.scenarios.realistic.calibrated;
  const days = (d.built.input.longHistory ?? d.built.input.variableHistory).length;
  return (
    <p className="note">
      {c ? (
        <>
          Margem de erro: refazendo a previsão em {c.samples} datas passadas, o gasto real dos {PROJECTION_HORIZON} dias seguintes caiu dentro da faixa em{" "}
          {c.inBand} delas ({Math.round((c.inBand / c.samples) * 100)}%). Em 8 de cada 10, ficou entre {pctOf(c.low)} {c.low < 1 ? "abaixo" : "acima"} e {pctOf(c.high)}{" "}
          {c.high < 1 ? "abaixo" : "acima"} do realista.{" "}
          {cal !== null && cal !== 1 && (
            <>
              Por isso o gasto variável do cenário realista foi corrigido em {pctOf(cal)} para {cal > 1 ? "cima" : "baixo"}; o conservador e o Livre só são
              corrigidos para cima.{" "}
            </>
          )}
        </>
      ) : (
        <>Margem de erro: ainda sem histórico para conferir a previsão no passado. </>
      )}
      {seasonal === null
        ? `Sazonalidade: entra quando houver um ano de histórico (faltam ${Math.max(0, SEASONAL_REQUIRED_DAYS - days)} dias).`
        : seasonal === 1
          ? "Sazonalidade: o mesmo período do ano passado gastou na média, sem ajuste."
          : `Sazonalidade: o mesmo período do ano passado gastou ${pctOf(seasonal)} ${seasonal > 1 ? "acima" : "abaixo"} da média do ano; a previsão foi ajustada.`}
    </p>
  );
}
