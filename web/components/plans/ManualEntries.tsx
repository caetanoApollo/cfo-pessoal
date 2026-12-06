import { useState } from "react";
import type { Dashboard } from "../../../src/demo/pipeline";
import { manualTotals, type ManualItem, type ManualSide } from "../../../src/ledger/manual";
import { useSave, toInput } from "../../api";
import { dayMonth, parseBRLInput } from "../../format";
import { M } from "../../privacy";

/**
 * Bens e dívidas que o Open Finance não lê: dinheiro vivo, carro, moto, imóvel, dívida com alguém.
 * Entram no patrimônio pelo valor que você informa e ficam até você mudar ou apagar.
 */
export function ManualEntries({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const items = d.data.manual ?? [];
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const t = manualTotals(items);

  return (
    <article className="card" aria-labelledby="manual-h">
      <div className="card-head">
        <h2 id="manual-h">Fora do banco</h2>
        {live && editing === null && (
          <button className="btn-quiet" onClick={() => setEditing("new")}>
            Adicionar
          </button>
        )}
      </div>
      {items.length === 0 && editing === null && (
        <p className="support">
          Dinheiro em espécie, carro, moto, imóvel ou uma dívida com alguém. O valor que você informar entra no patrimônio.
          {!live && " Para adicionar, abra pelo servidor local ou destranque o cofre."}
        </p>
      )}
      {items.length > 0 && (
        <ul className="kv manual-list">
          {items.map((m) =>
            editing === m.id ? (
              <li key={m.id} className="manual-edit">
                <ManualForm item={m} reload={reload} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <li key={m.id}>
                <span>
                  {m.name}
                  <small className="muted">
                    {" "}
                    {m.side === "asset" ? "bem" : "dívida"} · informado em {dayMonth(m.updatedAt)}
                    {m.depreciation ? ` · perde ${String(m.depreciation).replace(".", ",")}% ao ano` : ""}
                  </small>
                  {m.stale && <small className="bad"> Faz mais de 6 meses: confira o valor.</small>}
                </span>
                <span className="manual-val">
                  <M v={m.side === "asset" ? m.current : -m.current} />
                  {live && (
                    <button className="link" onClick={() => setEditing(m.id)} aria-label={`Editar ${m.name}`}>
                      Editar
                    </button>
                  )}
                </span>
              </li>
            ),
          )}
          <li className="total-row">
            <span>Somado ao patrimônio</span>
            <M v={t.net} signed />
          </li>
        </ul>
      )}
      {editing === "new" && <ManualForm reload={reload} onDone={() => setEditing(null)} />}
    </article>
  );
}

function ManualForm({ item, reload, onDone }: { item?: ManualItem; reload: () => Promise<void>; onDone: () => void }) {
  const [name, setName] = useState(item?.name ?? "");
  const [side, setSide] = useState<ManualSide>(item?.side ?? "asset");
  // Editar parte do valor de hoje (já com a perda): salvar vira o novo ponto de partida.
  const [value, setValue] = useState(item ? toInput(item.current) : "");
  const [dep, setDep] = useState(item?.depreciation ? String(item.depreciation).replace(".", ",") : "");
  const depNum = dep.trim() === "" ? 0 : Number(dep.replace(",", "."));
  const depOk = Number.isFinite(depNum) && depNum >= 0 && depNum <= 50;
  const { busy, error, save } = useSave(reload);
  const v = parseBRLInput(value);
  const valid = name.trim() !== "" && v !== null && v > 0n && depOk;

  return (
    <form
      className="goal-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        if (await save("./api/manual", { id: item?.id, name: name.trim(), side, value: String(v), depreciation: side === "asset" ? depNum : 0 })) onDone();
      }}
    >
      <label>
        <span className="label">Nome</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Fiesta 2013, dinheiro em casa" autoFocus />
      </label>
      <div className="row3">
        <label>
          <span className="label">Tipo</span>
          <select value={side} onChange={(e) => setSide(e.target.value as ManualSide)}>
            <option value="asset">Bem (soma)</option>
            <option value="liability">Dívida (subtrai)</option>
          </select>
        </label>
        <label>
          <span className="label">Valor hoje</span>
          <span className="money-in">
            <span>R$</span>
            <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="30.000" />
          </span>
        </label>
        {side === "asset" && (
          <label>
            <span className="label">Perde por ano (opcional)</span>
            <span className="money-in">
              <input inputMode="decimal" value={dep} onChange={(e) => setDep(e.target.value)} placeholder="0" aria-label="Perda por ano em porcentagem" />
              <span>%</span>
            </span>
          </label>
        )}
      </div>
      {side === "asset" && (
        <p className="support">
          Com uma perda por ano, o valor cai um pouco a cada dia e o patrimônio acompanha. Para carro e moto, a tabela FIPE do modelo dá uma boa referência. A cada 6
          meses o app pede para conferir.
        </p>
      )}
      {!depOk && <p className="connect-msg">A perda por ano vai de 0 a 50%.</p>}
      {error && <p className="connect-msg">{error}</p>}
      <div className="form-foot">
        {item && (
          <button
            type="button"
            className="link bad-link"
            disabled={busy}
            onClick={async () => {
              if (confirm(`Apagar ${item.name}?`) && (await save("./api/manual", { id: item.id, remove: true }))) onDone();
            }}
          >
            Apagar
          </button>
        )}
        <button type="button" className="btn-quiet" onClick={onDone} disabled={busy}>
          Cancelar
        </button>
        <button type="submit" className="btn-primary" disabled={busy || !valid}>
          {item ? "Salvar" : "Adicionar"}
        </button>
      </div>
    </form>
  );
}
