import { vaultMode } from "../vault";
import { Fragment, useMemo, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import type { Tx, TxKind } from "../../src/domain/types";
import { categoriesForMonth } from "../../src/engines/analysis";
import { categoryLabel } from "../../src/ledger/categories";
import { describeTx } from "../../src/ledger/describe";
import { ruleKey } from "../../src/ledger/userKinds";
import { nameKey } from "../../src/ledger/names";
import { KIND_LABEL, dayMonth, pct, weekday } from "../format";
import { M } from "../privacy";
import { ConnectBank } from "../components/ConnectBank";
import { TxEditor } from "../components/TxEditor";
import { catColor } from "../components/spend-charts";
import { useSpend } from "../useSpend";

type KindFilter = "all" | "review" | "spend" | "income" | "moves";
const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: "all", label: "Tudo" },
  { id: "spend", label: "Gastos" },
  { id: "income", label: "Entradas" },
  { id: "moves", label: "Fatura, transferência e investimento" },
  { id: "review", label: "A revisar" },
];
const MOVES: TxKind[] = ["card_payment", "transfer_internal", "investment_move"];
const matchKind = (f: KindFilter, k: TxKind) =>
  f === "all" || (f === "spend" && (k === "expense" || k === "refund")) || (f === "income" && k === "income") || (f === "moves" && MOVES.includes(k));

/** Dias por página: a lista é agrupada por dia, então a paginação também. */
const PAGE_DAYS = 14;
const MONTH_NAME = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

export function Transactions({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const [account, setAccount] = useState<string>("all");
  const [kind, setKind] = useState<KindFilter>(() => (location.hash === "#revisar" ? "review" : "all"));
  const [category, setCategory] = useState<string | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const tagsOf = d.data.tags ?? {};
  const splits = d.data.splits ?? {};
  const knownTags = useMemo(() => {
    const n = new Map<string, number>();
    for (const list of Object.values(d.data.tags ?? {})) for (const t of list) n.set(t, (n.get(t) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [d]);
  const [editing, setEditing] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [pages, setPages] = useState(1);
  const { entries, asOf, titles } = useSpend(d);
  const oneOffIds = useMemo(() => new Set(d.data.oneOffTxIds), [d]);
  const manualCat = useMemo(() => new Set(d.data.categoryManualIds ?? []), [d]);
  const sameCount = useMemo(() => {
    const n = new Map<string, number>();
    for (const t of d.txs) if (!t.removedAt) n.set(ruleKey(t), (n.get(ruleKey(t)) ?? 0) + 1);
    return n;
  }, [d]);
  const text = useMemo(() => new Map(d.txs.map((t) => [t.id, { ...describeTx(t.description), title: titles.get(t.id)! }])), [d, titles]);
  const review = useMemo(() => new Set(d.ambiguities.flatMap((a) => a.txIds)), [d]);

  const month = asOf.slice(0, 7);
  const cats = useMemo(() => categoriesForMonth(entries, month, 3).filter((c) => c.total > 0n), [entries, month]);
  const monthTotal = cats.reduce((s, c) => s + c.total, 0n);
  const maxCat = cats[0]?.total ?? 1n;

  const days = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = d.txs
      .filter((t) => !t.removedAt)
      .filter((t) => account === "all" || t.accountId === account)
      .filter((t) => (kind === "review" ? review.has(t.id) : matchKind(kind, t.kind)))
      .filter(
        (t) =>
          !category || ((t.kind === "expense" || t.kind === "refund") && (splits[t.id] ? splits[t.id]!.some((p) => p.category === category) : t.categoryId === category)),
      )
      .filter((t) => !tag || (tagsOf[t.id] ?? []).includes(tag))
      .filter((t) => !needle || t.description.toLowerCase().includes(needle) || text.get(t.id)!.title.toLowerCase().includes(needle))
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
    const groups: { date: string; txs: Tx[]; spent: bigint }[] = [];
    for (const t of rows) {
      let g = groups.at(-1);
      if (!g || g.date !== t.date) groups.push((g = { date: t.date, txs: [], spent: 0n }));
      g.txs.push(t);
      if (t.kind === "expense") g.spent += t.amount < 0n ? -t.amount : t.amount;
      else if (t.kind === "refund") g.spent -= t.amount;
    }
    return groups;
  }, [d, account, kind, category, tag, q, review, text, splits, tagsOf]);

  const shown = days.slice(0, pages * PAGE_DAYS);
  const reset = () => setPages(1);
  const pickCategory = (c: string | null) => {
    setCategory((cur) => (cur === c ? null : c));
    if (c && kind !== "spend" && kind !== "all") setKind("all");
    reset();
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Transações</h1>
        <p className="lead">Toque num lançamento para corrigir a categoria ou o tipo. A correção vale para as próximas iguais, se você quiser.</p>
      </header>

      <div className="accounts-strip" role="group" aria-label="Filtrar por conta">
        <button className={account === "all" ? "acc on" : "acc"} aria-pressed={account === "all"} onClick={() => (setAccount("all"), reset())}>
          <span>Todas as contas</span>
          <M v={d.worth.liquid} />
        </button>
        {d.data.accounts.map((a) => (
          <button key={a.id} className={account === a.id ? "acc on" : "acc"} aria-pressed={account === a.id} onClick={() => (setAccount(a.id), reset())}>
            <span>{d.accountNames[a.id]}</span>
            <M v={d.balances[a.id] ?? 0n} className={(d.balances[a.id] ?? 0n) < 0n ? "out" : ""} />
          </button>
        ))}
        {live && !vaultMode && <ConnectBank label="Conectar banco" onConnected={() => location.reload()} />}
      </div>

      <div className="tx-layout">
        <div className="list-col">
          <div className="filters">
            <input type="search" placeholder="Buscar por nome ou descrição" value={q} onChange={(e) => (setQ(e.target.value), reset())} aria-label="Buscar lançamento" />
            <div className="chips" role="group" aria-label="Tipo de lançamento">
              {KIND_FILTERS.map((k) => (
                <button key={k.id} aria-pressed={kind === k.id} onClick={() => (setKind(k.id), reset())}>
                  {k.id === "review" && review.size ? `${k.label} (${review.size})` : k.label}
                </button>
              ))}
              {knownTags.slice(0, 6).map((x) => (
                <button key={`tag-${x}`} className="chip-tag" aria-pressed={tag === x} onClick={() => (setTag((cur) => (cur === x ? null : x)), reset())}>
                  #{x}
                </button>
              ))}
              {category && (
                <button aria-pressed className="chip-x" onClick={() => pickCategory(null)} aria-label={`Tirar o filtro ${categoryLabel(category)}`}>
                  {categoryLabel(category)} ×
                </button>
              )}
            </div>
          </div>

          <div className="card flush">
            {shown.map((g) => (
              <section key={g.date} className="day" aria-label={dayMonth(g.date)}>
                <header className="day-head">
                  <span>
                    <b>{dayMonth(g.date)}</b> {weekday(g.date)}
                  </span>
                  {g.spent > 0n && (
                    <span className="day-spent">
                      gasto <M v={g.spent} />
                    </span>
                  )}
                </header>
                <ul className="tx-list">
                  {g.txs.map((t) => {
                    const tt = text.get(t.id)!;
                    const spend = t.kind === "expense" || t.kind === "refund";
                    const meta = [spend ? categoryLabel(t.categoryId) : KIND_LABEL[t.kind], d.accountNames[t.accountId]];
                    const open = editing === t.id;
                    const Row = live ? "button" : "div";
                    return (
                      <Fragment key={t.id}>
                        <li className={review.has(t.id) ? "tx flag" : "tx"}>
                          <Row className="tx-row" {...(live ? { "aria-expanded": open, onClick: () => setEditing((e) => (e === t.id ? null : t.id)) } : {})}>
                            <span className={`avatar ${spend ? "" : "alt"}`} aria-hidden="true">
                              {tt.title
                                .replace(/[^\p{L}\p{N}]/gu, "")
                                .charAt(0)
                                .toUpperCase() || "?"}
                            </span>
                            <span className="tx-main">
                              <span className="tx-title">{tt.title}</span>
                              <span className="tx-meta">
                                {meta.join(" · ")}
                                {t.kindLocked && " · tipo seu"}
                                {manualCat.has(t.id) && spend && " · categoria sua"}
                                {review.has(t.id) && <em className="tag-review"> · revisar par</em>}
                                {t.refundOfId && " · abate a compra original"}
                                {splits[t.id] && " · dividida"}
                                {(tagsOf[t.id] ?? []).map((x) => (
                                  <span key={x} className="tag mini">
                                    {x}
                                  </span>
                                ))}
                                {oneOffIds.has(t.id) && " · pontual"}
                              </span>
                            </span>
                            <M v={t.amount} signed className={`tx-amount ${t.amount < 0n ? "out" : "in"}`} />
                          </Row>
                        </li>
                        {open && (
                          <li className="editor">
                            <TxEditor
                              tx={t}
                              oneOff={oneOffIds.has(t.id)}
                              categoryManual={manualCat.has(t.id)}
                              ownName={(d.data.names ?? {})[nameKey(t)] ?? null}
                              autoName={describeTx(t.description).title}
                              tags={tagsOf[t.id] ?? []}
                              tagsFromPlace={(d.data.tagRules ?? {})[nameKey(t)] ?? []}
                              knownTags={knownTags}
                              split={(d.data.splits ?? {})[t.id]}
                              sameCount={sameCount.get(ruleKey(t)) ?? 1}
                              label={tt.title}
                              onSaved={reload}
                              onClose={() => setEditing(null)}
                            />
                          </li>
                        )}
                      </Fragment>
                    );
                  })}
                </ul>
              </section>
            ))}
            {days.length === 0 && <p className="support pad">Nenhum lançamento com esses filtros.</p>}
          </div>
          {days.length > shown.length && (
            <button className="btn-secondary more" onClick={() => setPages((p) => p + 1)}>
              Mostrar mais {Math.min(PAGE_DAYS, days.length - shown.length)} dias
            </button>
          )}
        </div>

        <aside className="card side">
          <h2>{MONTH_NAME[Number(month.slice(5, 7)) - 1]![0]!.toUpperCase() + MONTH_NAME[Number(month.slice(5, 7)) - 1]!.slice(1)} por categoria</h2>
          <p className="side-total">
            <M v={monthTotal} /> <span className="muted">até hoje</span>
          </p>
          <ul className="cat-filter">
            {cats.map((c, i) => (
              <li key={c.category}>
                <button aria-pressed={category === c.category} onClick={() => pickCategory(c.category)}>
                  <span className="hb-row">
                    <span className="hb-name">
                      <i className="dot" style={{ background: catColor(i) }} />
                      {categoryLabel(c.category)}
                    </span>
                    <M v={c.total} />
                  </span>
                  <span className="hb-track thin">
                    <i style={{ width: `${pct(c.total, maxCat)}%`, background: catColor(i) }} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="support">Toque numa categoria para filtrar a lista.</p>
        </aside>
      </div>
    </div>
  );
}
