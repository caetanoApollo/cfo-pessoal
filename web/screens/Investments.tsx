import { useMemo, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { CLASS_LABEL, classOf, portfolio, profitOf, rateLabel, subtypeLabel, type Investment, type InvestmentClass } from "../../src/engines/investments";
import { WorthChart } from "../components/charts";
import { Columns } from "../components/spend-charts";
import { passiveIncome } from "../../src/ledger/income";
import { dayMonth, monthLabel, parseBRLInput } from "../format";
import { postJSON } from "../api";
import { costKey } from "../../src/ledger/investmentsStore";
import { M, usePrivacy } from "../privacy";

/** Cor de cada classe: uma família por tipo de risco, para a barra de alocação ler de relance. */
const CLASS_COLOR: Record<InvestmentClass, string> = {
  fixed: "var(--c-fixed)",
  treasury: "var(--c-treasury)",
  funds: "var(--c-funds)",
  stocks: "var(--c-stocks)",
  reits: "var(--c-reits)",
  etf: "var(--c-etf)",
  bdr: "var(--c-bdr)",
  pension: "var(--c-pension)",
  coe: "var(--c-coe)",
  other: "var(--c-other)",
};

const pct = (v: number, digits = 1) => `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: digits, minimumFractionDigits: digits })}%`;
const fmtDate = (d: string) => `${dayMonth(d)} ${d.slice(0, 4)}`;
const num = (v: number, max = 8) => v.toLocaleString("pt-BR", { maximumFractionDigits: max });

export function Investments({ d, go, live = false, reload }: { d: Dashboard; go: (r: "assistente") => void; live?: boolean; reload?: () => Promise<void> }) {
  const list = d.data.investments ?? [];
  const p = useMemo(() => portfolio(list, d.data.today), [list, d.data.today]);
  const [filter, setFilter] = useState<InvestmentClass | "all">("all");
  const [open, setOpen] = useState<string | null>(null);
  const history = (d.data.investmentHistory ?? []).map((h) => ({ date: h.date, net: h.total }));
  const accountsTotal = d.data.accounts.filter((a) => a.type === "investment").reduce((s, a) => s + (d.balances[a.id] ?? 0n), 0n);

  if (p.count === 0)
    return (
      <div className="page">
        <header className="page-head">
          <h1>Investimentos</h1>
          <p className="lead">
            {accountsTotal > 0n ? (
              <>
                Você tem <M v={accountsTotal} /> investidos, mas o detalhe de cada aplicação ainda não foi lido. Ele aparece depois do próximo sync.
              </>
            ) : (
              "Nenhuma aplicação encontrada nos bancos conectados. Elas aparecem aqui depois do próximo sync."
            )}
          </p>
        </header>
      </div>
    );

  const shown = filter === "all" ? p.classes : p.classes.filter((c) => c.cls === filter);
  return (
    <div className="page">
      <header className="page-head">
        <h1>Investimentos</h1>
        <p className="lead">
          <b>
            <M v={p.total} />
          </b>{" "}
          em {p.count === 1 ? "1 aplicação" : `${p.count} aplicações`}
          {p.byInstitution.length > 1 ? `, em ${p.byInstitution.length} instituições` : p.byInstitution[0] ? `, no ${p.byInstitution[0].name}` : ""}.
          {p.asOf && (p.asOf > d.data.today ? " Valores do banco atualizados até hoje." : ` Valores informados pelo banco em ${fmtDate(p.asOf)}.`)}
        </p>
      </header>

      <article className="card inv-top">
        <div className="alloc-bar" role="img" aria-label={p.classes.map((c) => `${c.label} ${pct(c.share)}`).join(", ")}>
          {p.classes.map((c) => (
            <i key={c.cls} style={{ flexGrow: Math.max(c.share, 0.004), background: CLASS_COLOR[c.cls] }} title={`${c.label}: ${pct(c.share)}`} />
          ))}
        </div>
        <ul className="alloc-key">
          {p.classes.map((c) => (
            <li key={c.cls}>
              <button aria-pressed={filter === c.cls} onClick={() => setFilter(filter === c.cls ? "all" : c.cls)}>
                <i style={{ background: CLASS_COLOR[c.cls] }} />
                <span>{c.label}</span>
                <b>{pct(c.share)}</b>
                <M v={c.total} short />
              </button>
            </li>
          ))}
        </ul>
        <ul className="stats">
          <li>
            <span>Valor hoje</span>
            <M v={p.total} />
          </li>
          {p.invested !== null && (
            <li>
              <span>Aplicado{p.profitCoverage < 0.999 ? "*" : ""}</span>
              <M v={p.invested} />
            </li>
          )}
          {p.profit !== null && (
            <li>
              <span>Resultado{p.profitCoverage < 0.999 ? "*" : ""}</span>
              <M v={p.profit} signed className={p.profit >= 0n ? "good" : "bad"} />
            </li>
          )}
          {p.liquid !== null && (
            <li>
              <span>Dá para resgatar hoje</span>
              <M v={p.liquid} />
            </li>
          )}
          {p.largest && (
            <li>
              <span>Maior posição</span>
              <b>{pct(p.largest.share, 0)}</b>
            </li>
          )}
        </ul>
        {p.invested !== null && p.profitCoverage < 0.999 && (
          <p className="support">* Só das aplicações em que o banco informa quanto foi aplicado ({pct(p.profitCoverage, 0)} da carteira).</p>
        )}
        {p.invested === null && <p className="support">O banco não informa quanto foi aplicado nem o lucro de cada aplicação (o Open Finance costuma não informar), então aqui aparece só o valor de hoje.</p>}
      </article>

      <Income d={d} />

      <div className="two wide-left">
        <article className="card">
          <h2>Evolução da carteira</h2>
          {history.length >= 3 ? (
            <WorthChart series={history} pointLabel={(x) => fmtDate(x)} deltaLabel="desde a leitura anterior" ariaLabel="Valor da carteira em cada leitura" />
          ) : (
            <p className="support">A curva aparece a partir da terceira leitura. Cada sync grava o valor de cada aplicação no dia.</p>
          )}
        </article>
        <div className="col-stack">
          <article className="card">
            <h2>Vencimentos em 12 meses</h2>
            {p.maturities.length === 0 ? (
              <p className="support">Nenhuma aplicação vence nos próximos 12 meses.</p>
            ) : (
              <ul className="agenda">
                {p.maturities.map((m) => (
                  <li key={m.inv.id}>
                    <span className="when">
                      <b>{m.dueDate.slice(8, 10)}</b>
                      <small>{dayMonth(m.dueDate).split(" ")[1]}</small>
                    </span>
                    <span className="what">
                      {m.inv.name}
                      <small className="muted"> · em {m.days} dias</small>
                    </span>
                    <M v={m.inv.balance} short />
                  </li>
                ))}
              </ul>
            )}
          </article>
          {p.byInstitution.length > 1 && (
            <article className="card">
              <h2>Por instituição</h2>
              <ul className="kv">
                {p.byInstitution.map((i) => (
                  <li key={i.name}>
                    <span>
                      {i.name} <small className="muted">{pct(i.share, 0)}</small>
                    </span>
                    <M v={i.total} />
                  </li>
                ))}
              </ul>
            </article>
          )}
          <button className="ask-ai" onClick={() => go("assistente")}>
            <b>Perguntar sobre a carteira</b>
            <span>O assistente lê estas aplicações e responde sobre alocação, vencimentos e rentabilidade.</span>
          </button>
        </div>
      </div>

      {shown.map((c) => (
        <article key={c.cls} className="card inv-class">
          <div className="card-head">
            <h2>
              <i className="dot" style={{ background: CLASS_COLOR[c.cls] }} />
              {c.label}
            </h2>
            <span className="muted">
              <M v={c.total} /> · {pct(c.share)}
            </span>
          </div>
          <ul className="inv-list">
            {c.items.map((i) => (
              <Holding key={i.id} i={i} total={p.total} open={open === i.id} toggle={() => setOpen(open === i.id ? null : i.id)} live={live} reload={reload} />
            ))}
          </ul>
        </article>
      ))}
      {filter !== "all" && (
        <button className="btn-quiet" onClick={() => setFilter("all")}>
          Mostrar todas as classes
        </button>
      )}
    </div>
  );
}

/** Quanto você aplicou: informado na tela quando o banco não informa (Open Finance costuma não informar). */
function CostEdit({ i, reload }: { i: Investment; reload?: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async (amount: bigint | null) => {
    setBusy(true);
    setErr(null);
    try {
      await postJSON("./api/investments/cost", { key: costKey(i), amount: amount === null ? null : amount.toString() });
      await reload?.();
      setEditing(false);
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy(false);
  };
  if (!editing)
    return (
      <div className="inv-cost">
        <button className="btn-link inline" onClick={() => setEditing(true)}>
          {i.invested === null ? "Informar quanto aplicou" : "Corrigir valor aplicado"}
        </button>
        {i.investedManual && (
          <button className="btn-link inline" disabled={busy} onClick={() => save(null)}>
            Voltar ao do banco
          </button>
        )}
      </div>
    );
  return (
    <form
      className="inv-cost"
      onSubmit={(e) => {
        e.preventDefault();
        const v = parseBRLInput(value);
        if (v === null || v <= 0n) return setErr("Valor inválido.");
        void save(v);
      }}
    >
      <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Total aplicado, ex.: 5.000,00" aria-label="Total aplicado" autoFocus />
      <button className="btn-primary" type="submit" disabled={busy}>
        {busy ? "Salvando…" : "Salvar"}
      </button>
      <button className="btn-quiet" type="button" onClick={() => setEditing(false)}>
        Cancelar
      </button>
      {err && <small className="bad">{err}</small>}
    </form>
  );
}

function Holding({ i, total, open, toggle, live, reload }: { i: Investment; total: bigint; open: boolean; toggle: () => void; live: boolean; reload?: () => Promise<void> }) {
  const { hidden } = usePrivacy();
  const r = rateLabel(i);
  const pr = profitOf(i);
  const meta = [subtypeLabel(i), i.issuer, r, i.dueDate ? `vence ${fmtDate(i.dueDate)}` : null].filter(Boolean).join(" · ");
  const share = total > 0n ? Number((i.balance * 10000n) / total) / 10000 : 0;
  return (
    <li className={open ? "open" : ""}>
      <button className="inv-row" aria-expanded={open} onClick={toggle}>
        <span className="inv-main">
          <span className="inv-name">
            {i.code && classOf(i) !== "funds" && <span className="ticker">{i.code}</span>}
            {i.name}
          </span>
          <span className="inv-meta">{meta}</span>
        </span>
        <span className="inv-nums">
          <M v={i.balance} />
          <span className="inv-sub">
            {pr && !hidden ? (
              <span className={pr.value >= 0n ? "good" : "bad"}>
                {pr.value >= 0n ? "+" : ""}
                {pr.pct !== null ? `${num(pr.pct, 2)}%` : ""}
              </span>
            ) : null}
            <span className="muted">{pct(share)}</span>
          </span>
        </span>
      </button>
      {open && (
        <dl className="inv-detail">
          {i.invested !== null && (
            <div>
              <dt>Aplicado{i.investedManual ? " (informado por você)" : ""}</dt>
              <dd>
                <M v={i.invested} />
              </dd>
            </div>
          )}
          {live && <CostEdit i={i} reload={reload} />}
          {pr && (
            <div>
              <dt>Resultado{pr.estimated ? " (valor hoje menos aplicado)" : ""}</dt>
              <dd>
                <M v={pr.value} signed />
              </dd>
            </div>
          )}
          {i.gross !== null && i.gross !== i.balance && (
            <div>
              <dt>Valor bruto</dt>
              <dd>
                <M v={i.gross} />
              </dd>
            </div>
          )}
          {i.taxes !== null && i.taxes !== 0n && (
            <div>
              <dt>IR e IOF</dt>
              <dd>
                <M v={i.taxes} />
              </dd>
            </div>
          )}
          {i.withdrawable !== null && (
            <div>
              <dt>Disponível para resgate</dt>
              <dd>
                <M v={i.withdrawable} />
              </dd>
            </div>
          )}
          {i.quantity !== null && (
            <div>
              <dt>Quantidade</dt>
              <dd>{hidden ? "••••" : num(i.quantity)}</dd>
            </div>
          )}
          {i.unitValue !== null && (
            <div>
              <dt>Preço da cota</dt>
              <dd>{hidden ? "R$ ••••" : `R$ ${num(i.unitValue, 6)}`}</dd>
            </div>
          )}
          {i.lastMonthRate !== null && (
            <div>
              <dt>Rentabilidade no mês</dt>
              <dd>{num(i.lastMonthRate, 2)}%</dd>
            </div>
          )}
          {i.lastTwelveMonthsRate !== null && (
            <div>
              <dt>Rentabilidade em 12 meses</dt>
              <dd>{num(i.lastTwelveMonthsRate, 2)}%</dd>
            </div>
          )}
          {i.issueDate && (
            <div>
              <dt>Emissão</dt>
              <dd>{fmtDate(i.issueDate)}</dd>
            </div>
          )}
          {i.code && (
            <div>
              <dt>{classOf(i) === "funds" ? "CNPJ do fundo" : "Código"}</dt>
              <dd>{i.code}</dd>
            </div>
          )}
          {i.isin && (
            <div>
              <dt>ISIN</dt>
              <dd>{i.isin}</dd>
            </div>
          )}
          <div>
            <dt>Instituição</dt>
            <dd>{i.institution}</dd>
          </div>
          {i.date && (
            <div>
              <dt>Data da cota</dt>
              <dd>
                {fmtDate(i.date)}
                {/* Alguns bancos mandam a cota do próximo dia útil: o valor é o mesmo, a data vem adiantada. */}
                {i.date > new Date().toLocaleDateString("sv-SE") && <small className="muted"> informada adiantada pelo banco</small>}
              </dd>
            </div>
          )}
          <div>
            <dt>Classe</dt>
            <dd>{CLASS_LABEL[classOf(i)]}</dd>
          </div>
        </dl>
      )}
    </li>
  );
}

/** Proventos: dividendos, JCP, rendimento de FII e cupons que a Pluggy informa nos movimentos. */
function Income({ d }: { d: Dashboard }) {
  const events = d.data.income ?? [];
  const pi = useMemo(() => passiveIncome(events, d.data.investments ?? [], d.data.today), [events, d.data.investments, d.data.today]);
  return (
    <article className="card" aria-labelledby="prov-h">
      <h2 id="prov-h">Proventos</h2>
      {pi.last12 === 0n ? (
        <p className="support">
          Nenhum provento nos últimos 12 meses nos dados da Pluggy. Dividendos, JCP, rendimentos de FII e cupons aparecem aqui quando o banco ou a corretora informar
          nos movimentos das aplicações (lidos uma vez por dia).
        </p>
      ) : (
        <>
          <p className="lead small">
            <M v={pi.last12} /> em 12 meses, média de <M v={pi.perMonth} /> por mês
            {pi.yieldOnCost !== null && <> · yield on cost {(pi.yieldOnCost * 100).toFixed(2).replace(".", ",")}%</>}.
          </p>
          <Columns
            items={pi.months.map((m) => ({ key: m.month, label: monthLabel(m.month).split(" ")[0]!, value: m.total, on: m.month === d.data.today.slice(0, 7) }))}
            height={110}
            valueOnAll
          />
          {pi.yieldOnCost === null && <p className="support">Yield on cost aparece quando todas as aplicações que pagaram tiverem o valor aplicado (do banco ou informado por você).</p>}
          <ul className="kv">
            {pi.byAsset.map((a) => (
              <li key={a.code ?? a.name}>
                <span>
                  {a.code && <span className="ticker">{a.code}</span>} {a.name}
                </span>
                <M v={a.total} />
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
