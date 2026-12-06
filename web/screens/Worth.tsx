import type { Dashboard } from "../../src/demo/pipeline";
import { monthCash } from "../../src/engines/analysis";
import { WorthChart } from "../components/charts";
import { dayMonth, monthLabel } from "../format";
import { M } from "../privacy";
import { ManualEntries } from "../components/plans/ManualEntries";
import { manualTotals } from "../../src/ledger/manual";

export function Worth({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const manual = manualTotals(d.data.manual ?? []);
  const cardDebt = d.worth.liabilities - manual.liabilities;
  const first = d.worthSeries[0]!;
  const last = d.worthSeries.at(-1)!;
  const growth = last.net - first.net;
  // Média de cada semana, contada de hoje para trás: o salário entra e sai em poucos dias e a curva
  // diária vira serrote. A média semanal mostra a tendência sem esconder os meses bons e ruins.
  const weekly: { date: string; net: bigint }[] = [];
  for (let end = d.worthSeries.length; end > 0; end -= 7) {
    const chunk = d.worthSeries.slice(Math.max(0, end - 7), end);
    weekly.unshift({
      date: chunk.at(-1)!.date,
      net: chunk.reduce((s, p) => s + p.net, 0n) / BigInt(chunk.length),
    });
  }
  const cashIds = new Set(d.data.accounts.filter((a) => a.type === "checking" || a.type === "savings").map((a) => a.id));
  const byType = (types: string[]) => d.data.accounts.filter((a) => types.includes(a.type)).reduce((s, a) => s + (d.balances[a.id] ?? 0n), 0n);
  const full = d.months.slice(0, -1);
  const months = full.length;
  const avgRate = full.filter((m) => m.savingsRate !== null).reduce((s, m) => s + m.savingsRate!, 0) / Math.max(1, months);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Patrimônio</h1>
        <p className="lead">
          O patrimônio líquido cresceu <M v={growth} /> desde {dayMonth(first.date)} de {first.date.slice(0, 4)}, com taxa de poupança média de{" "}
          {(avgRate * 100).toFixed(1).replace(".", ",")}% em {months} meses completos.
        </p>
      </header>
      <div className="two wide-left">
        <article className="card">
          <h2>Patrimônio líquido, média de cada semana</h2>
          <WorthChart series={weekly} />
        </article>
        <article className="card">
          <h2>Composição hoje</h2>
          <ul className="kv">
            <li>
              <span>Conta corrente e poupança</span>
              <M v={byType(["checking", "savings"])} />
            </li>
            <li>
              <span>Investimentos</span>
              <M v={byType(["investment"])} />
            </li>
            {manual.assets > 0n && (
              <li>
                <span>Bens fora do banco</span>
                <M v={manual.assets} />
              </li>
            )}
            <li>
              <span>Dívida do cartão</span>
              <M v={-cardDebt} />
            </li>
            {manual.liabilities > 0n && (
              <li>
                <span>Dívidas fora do banco</span>
                <M v={-manual.liabilities} />
              </li>
            )}
            <li className="total-row">
              <span>Patrimônio líquido</span>
              <M v={d.worth.net} />
            </li>
          </ul>
        </article>
      </div>
      <ManualEntries d={d} live={live} reload={reload} />
      <article className="card">
        <h2>Mês a mês</h2>
        <p className="support wide-only">
          Começou com e Terminou com são o dinheiro em conta corrente e poupança. A sobra é o resultado do mês e mexe nesse saldo, não começa do zero. A poupança do mês
          em curso só aparece quando ele fecha.
        </p>
        <p className="support narrow-only">
          À direita, quanto havia em conta corrente e poupança no fim de cada mês. A sobra é o resultado do mês; a poupança do mês em curso só aparece quando ele fecha.
        </p>
        <ul className="kv month-rows narrow-only">
          {[...d.months].reverse().map((m, i) => {
            const c = monthCash(cashIds, d.data.opening, d.data.openingDate, d.txs, m.month, d.data.today);
            return (
              <li key={m.month}>
                <span>
                  {monthLabel(m.month)}
                  {i === 0 && <span className="muted"> parcial</span>}
                  <small>
                    entrou <M v={m.income} />, saiu <M v={m.spent} />, sobra <M v={m.net} signed />
                    {i === 0 || m.savingsRate === null ? "" : ` (${(m.savingsRate * 100).toFixed(1).replace(".", ",")}%)`}
                  </small>
                </span>
                <b>
                  <M v={c.end} />
                </b>
              </li>
            );
          })}
        </ul>
        <div className="scroll wide-only">
          <table className="num">
            <thead>
              <tr>
                <th>Mês</th>
                <th className="r">Começou com</th>
                <th className="r">Receita</th>
                <th className="r">Gasto</th>
                <th className="r">Sobra</th>
                <th className="r">Poupança</th>
                <th className="r">Terminou com</th>
              </tr>
            </thead>
            <tbody>
              {[...d.months].reverse().map((m, i) => {
                const c = monthCash(cashIds, d.data.opening, d.data.openingDate, d.txs, m.month, d.data.today);
                return (
                  <tr key={m.month}>
                    <td className="nw">
                      {monthLabel(m.month)}
                      {i === 0 && <span className="muted"> parcial</span>}
                    </td>
                    <td className="r">{c.start === null ? <span className="muted">sem dado</span> : <M v={c.start} />}</td>
                    <td className="r">
                      <M v={m.income} />
                    </td>
                    <td className="r">
                      <M v={m.spent} />
                    </td>
                    <td className="r">
                      <M v={m.net} signed />
                    </td>
                    <td className="r">{i === 0 || m.savingsRate === null ? "" : `${(m.savingsRate * 100).toFixed(1).replace(".", ",")}%`}</td>
                    <td className="r">
                      <b>
                        <M v={c.end} />
                      </b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}
