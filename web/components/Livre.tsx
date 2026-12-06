import { useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { LIVRE_HORIZON } from "../../src/demo/pipeline";
import { BalancePath } from "./charts";
import { dayMonth } from "../format";
import { M } from "../privacy";

/** Livre para decidir: quanto sobra para uma compra maior, com a conta aberta sob demanda. */
export function Livre({ d }: { d: Dashboard }) {
  const [open, setOpen] = useState(false);
  const l = d.livre;
  const end = l.days.at(-1)!;
  const endEqualsLowest = end.date === l.lowest.date;
  return (
    <section className="card livre" aria-labelledby="livre-h">
      <div className="livre-text">
        <h2 id="livre-h" className="label">Livre para decidir</h2>
        <p className="number-xl">
          <M v={l.free} animate />
        </p>
        <p className="support">
          O que dá para gastar numa compra maior nos próximos {LIVRE_HORIZON} dias. Já desconta faturas, contas, o seu gasto normal e mantém a reserva de <M v={d.data.reserve} />.
        </p>
        <button className="btn-quiet" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Esconder a conta" : "Ver a conta"}
        </button>
        <div className={`reveal ${open ? "on" : ""}`}>
          <div>
            <table className="calc">
              <tbody>
                <tr>
                  <td>Saldo em conta corrente e poupança</td>
                  <td><M v={d.built.input.liquidBalance} /></td>
                </tr>
                <tr>
                  <td>Faturas, contas e assinaturas até {dayMonth(end.date)}</td>
                  <td><M v={-l.obligations} /></td>
                </tr>
                <tr>
                  <td>Entradas confirmadas no período</td>
                  <td><M v={l.confirmedIncome} signed /></td>
                </tr>
                <tr>
                  <td>Gasto do dia a dia previsto</td>
                  <td><M v={-l.variableTotal} /></td>
                </tr>
                <tr className="sub">
                  <td>Saldo previsto em {dayMonth(end.date)}{endEqualsLowest ? ", o ponto mais baixo" : ""}</td>
                  <td><M v={end.balance} /></td>
                </tr>
                {!endEqualsLowest && (
                  <tr className="sub">
                    <td>Ponto mais baixo, em {dayMonth(l.lowest.date)}</td>
                    <td><M v={l.lowest.balance} /></td>
                  </tr>
                )}
                <tr>
                  <td>Reserva, nunca disponível</td>
                  <td><M v={-d.data.reserve} /></td>
                </tr>
                <tr className="total">
                  <td>Livre para decidir</td>
                  <td><M v={l.free} /></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="livre-chart">
        <BalancePath days={l.days} reserve={d.data.reserve} lowest={l.lowest} free={l.free} />
      </div>
    </section>
  );
}
