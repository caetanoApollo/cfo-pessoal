import { useState } from "react";
import type { Dashboard } from "../../../src/demo/pipeline";
import { addDays } from "../../../src/domain/dates";
import type { Receivable } from "../../../src/ledger/manual";
import { useSave, toInput } from "../../api";
import { dayMonth, parseBRLInput } from "../../format";
import { M } from "../../privacy";

/**
 * Contas a receber. Cada uma dá baixa sozinha quando entra na conta um crédito do mesmo valor
 * (com o nome do pagador no extrato, se você informar). Em aberto e com data, entra na projeção
 * como receita incerta: aparece no realista e no otimista, nunca no conservador nem no Livre.
 */
export function Receivables({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const today = d.data.today;
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [showPaid, setShowPaid] = useState(false);
  const open = d.receivables.filter((r) => !r.paidAt).sort((a, b) => a.due.localeCompare(b.due));
  // Recebidas nos últimos 60 dias; as mais velhas só ocupam espaço.
  const paid = d.receivables
    .filter((r) => r.paidAt && r.paidAt >= addDays(today, -60))
    .sort((a, b) => b.paidAt!.localeCompare(a.paidAt!));
  const openTotal = open.reduce((s, r) => s + r.amount, 0n);
  const late = open.filter((r) => r.due < today);
  const { busy, save } = useSave(reload);
  const txById = new Map(d.txs.map((t) => [t.id, t]));

  return (
    <article className="card" aria-labelledby="recv-h">
      <div className="card-head">
        <h2 id="recv-h">A receber</h2>
        {live && editing === null && (
          <button className="btn-quiet" onClick={() => setEditing("new")}>
            Nova conta
          </button>
        )}
      </div>
      {d.receivables.length === 0 && editing === null && (
        <p className="support">
          Dinheiro que alguém te deve. Quando cair um Pix do mesmo valor, a conta sai daqui sozinha.
          {!live && " Para registrar, abra pelo servidor local ou destranque o cofre."}
        </p>
      )}
      {open.length > 0 && (
        <p className="support">
          <M v={openTotal} /> em aberto{late.length > 0 && <>, {late.length === 1 ? "1 atrasada" : `${late.length} atrasadas`}</>}. As com data nos próximos
          dias entram no cenário realista e no otimista, não no conservador nem no Livre.
        </p>
      )}
      <ul className="goal-list">
        {open.map((r) =>
          editing === r.id ? (
            <li key={r.id}>
              <ReceivableForm item={r} today={today} reload={reload} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={r.id} className={r.due < today ? "late" : ""}>
              <div className="goal-top">
                <span className="goal-name">{r.name}</span>
                <span className="goal-amt">
                  <M v={r.amount} />
                </span>
              </div>
              <div className="goal-meta">
                <span className={r.due < today ? "bad" : ""}>
                  {r.due < today ? "Atrasada desde" : "Prevista para"} {dayMonth(r.due)}
                  {r.payer && <> · de {r.payer}</>}
                </span>
                {live && (
                  <span className="recv-acts">
                    <button className="link" disabled={busy} onClick={() => void save("./api/receivables", { id: r.id, paid: today })}>
                      Recebi
                    </button>
                    <button className="link" onClick={() => setEditing(r.id)}>
                      Editar
                    </button>
                  </span>
                )}
              </div>
            </li>
          ),
        )}
        {editing === "new" && (
          <li>
            <ReceivableForm today={today} reload={reload} onDone={() => setEditing(null)} />
          </li>
        )}
      </ul>
      {paid.length > 0 && (
        <>
          <button className="btn-link inline" aria-expanded={showPaid} onClick={() => setShowPaid(!showPaid)}>
            {showPaid ? "Esconder recebidas" : `Recebidas nos últimos 60 dias (${paid.length})`}
          </button>
          {showPaid && (
            <ul className="kv">
              {paid.map((r) => {
                const t = r.paidTxId ? txById.get(r.paidTxId) : undefined;
                return (
                  <li key={r.id}>
                    <span>
                      {r.name}
                      <small className="muted">
                        {" "}
                        {dayMonth(r.paidAt!)} · {t ? `baixa automática: ${t.description}` : "baixa sua"}
                      </small>
                    </span>
                    <span className="manual-val">
                      <M v={r.amount} />
                      {live && (
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() => {
                            if (confirm(`Apagar ${r.name} da lista?`)) void save("./api/receivables", { id: r.id, remove: true });
                          }}
                        >
                          Apagar
                        </button>
                      )}
                      {live && r.paidManual && (
                        <button className="link" disabled={busy} onClick={() => void save("./api/receivables", { id: r.id, paid: null })}>
                          Desfazer
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </article>
  );
}

function ReceivableForm({ item, today, reload, onDone }: { item?: Receivable; today: string; reload: () => Promise<void>; onDone: () => void }) {
  const [name, setName] = useState(item?.name ?? "");
  const [amount, setAmount] = useState(item ? toInput(item.amount) : "");
  const [due, setDue] = useState<string>(item?.due ?? addDays(today, 7));
  const [payer, setPayer] = useState(item?.payer ?? "");
  const { busy, error, save } = useSave(reload);
  const v = parseBRLInput(amount);
  const valid = name.trim() !== "" && v !== null && v > 0n && /^\d{4}-\d{2}-\d{2}$/.test(due);

  return (
    <form
      className="goal-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        if (await save("./api/receivables", { id: item?.id, name: name.trim(), amount: String(v), due, payer: payer.trim(), today })) onDone();
      }}
    >
      <label>
        <span className="label">O que é</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Site da Consertta, parcela 2" autoFocus />
      </label>
      <div className="row3">
        <label>
          <span className="label">Valor</span>
          <span className="money-in">
            <span>R$</span>
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1.500" />
          </span>
        </label>
        <label>
          <span className="label">Previsto para</span>
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <label>
        <span className="label">Quem paga (opcional)</span>
        <input value={payer} onChange={(e) => setPayer(e.target.value)} maxLength={40} placeholder="Como aparece no extrato" />
      </label>
      <p className="support">
        A conta dá baixa sozinha quando entrar na sua conta um crédito de exatamente esse valor{payer.trim() ? ` com "${payer.trim()}" no texto` : ""}.
      </p>
      {error && <p className="connect-msg">{error}</p>}
      <div className="form-foot">
        {item && (
          <button
            type="button"
            className="link bad-link"
            disabled={busy}
            onClick={async () => {
              if (confirm(`Apagar ${item.name}?`) && (await save("./api/receivables", { id: item.id, remove: true }))) onDone();
            }}
          >
            Apagar
          </button>
        )}
        <button type="button" className="btn-quiet" onClick={onDone} disabled={busy}>
          Cancelar
        </button>
        <button type="submit" className="btn-primary" disabled={busy || !valid}>
          {item ? "Salvar" : "Registrar"}
        </button>
      </div>
    </form>
  );
}
