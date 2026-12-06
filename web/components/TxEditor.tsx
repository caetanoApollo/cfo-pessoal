import { postJSON } from "../api";
import { useState } from "react";
import type { Tx, TxKind } from "../../src/domain/types";
import { CATEGORIES } from "../../src/ledger/categories";
import { USER_KINDS } from "../../src/ledger/userKinds";
import { KIND_LABEL } from "../format";
import type { SplitPart } from "../../src/engines/analysis";
import { SplitEditor, TagEditor } from "./TxExtras";

/**
 * Correção de uma transação: categoria (só para gasto e estorno), tipo e gasto pontual.
 * "Só esta" vale para a transação; "todas iguais" vira regra para o mesmo destinatário e sentido,
 * e vale também para as que chegarem depois.
 */
export function TxEditor({
  tx,
  sameCount,
  label,
  oneOff,
  categoryManual,
  ownName,
  autoName,
  tags,
  tagsFromPlace,
  knownTags,
  split,
  onSaved,
  onClose,
}: {
  tx: Tx;
  sameCount: number;
  label: string;
  oneOff: boolean;
  categoryManual: boolean;
  ownName: string | null;
  autoName: string;
  tags: string[];
  tagsFromPlace: string[];
  knownTags: string[];
  split: SplitPart[] | undefined;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<"one" | "same">("one");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(ownName ?? label);
  const [error, setError] = useState<string | null>(null);

  const post = async (path: string, payload: unknown, close: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await postJSON(path, payload);
      await onSaved();
      if (close) onClose();
      else setBusy(false);
    } catch (e) {
      setError(`Não foi salvo: ${(e as Error).message}`);
      setBusy(false);
    }
  };
  const saveKind = (kind: TxKind | null) => post("./api/transactions/kind", { txId: tx.id, kind, scope }, true);
  const saveCategory = (category: string | null) => post("./api/transactions/category", { txId: tx.id, category, scope }, true);
  const saveName = (n: string | null) => post("./api/transactions/name", { txId: tx.id, name: n }, false);
  const toggleOneOff = () => post("./api/transactions/one-off", { txId: tx.id, oneOff: !oneOff }, false);

  const dir = tx.amount < 0n ? "saídas" : "entradas";
  const short = label.length > 42 ? `${label.slice(0, 40).trimEnd()}…` : label;
  const spend = tx.kind === "expense" || tx.kind === "refund";
  return (
    <div className="kedit" role="group" aria-label="Corrigir transação">
      <form
        className="kname"
        onSubmit={(e) => {
          e.preventDefault();
          const v = name.trim();
          if (v && v !== label) saveName(v);
        }}
      >
        <label className="label" htmlFor={`name-${tx.id}`}>
          Nome do lugar
        </label>
        <div className="kname-row">
          <input id={`name-${tx.id}`} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} disabled={busy} autoComplete="off" />
          <button className="btn-quiet" type="submit" disabled={busy || !name.trim() || name.trim() === label}>
            Salvar nome
          </button>
          {ownName && (
            <button className="btn-quiet ghost" type="button" disabled={busy} onClick={() => (setName(autoName), saveName(null))}>
              Voltar ao automático
            </button>
          )}
        </div>
        <p className="khelp">Vale para todas as compras deste lugar, inclusive as próximas. O texto do banco era “{autoName}”.</p>
      </form>

      <div className="kscope" role="radiogroup" aria-label="Aplicar a">
        <label>
          <input type="radio" name={`scope-${tx.id}`} checked={scope === "one"} onChange={() => setScope("one")} /> Só esta
        </label>
        <label>
          <input type="radio" name={`scope-${tx.id}`} checked={scope === "same"} onChange={() => setScope("same")} />
          {sameCount > 1 ? ` Todas as ${sameCount} ${dir} de “${short}” e as próximas` : ` Esta e as próximas ${dir} de “${short}”`}
        </label>
      </div>

      {spend && (
        <div className="kgroup">
          <p className="label">Categoria</p>
          <div className="kchips">
            {CATEGORIES.map((c) => (
              <button key={c.key} disabled={busy} aria-pressed={tx.categoryId === c.key} onClick={() => saveCategory(c.key)}>
                {c.label}
              </button>
            ))}
            {categoryManual && (
              <button className="ghost" disabled={busy} onClick={() => saveCategory(null)}>
                Voltar ao automático
              </button>
            )}
          </div>
        </div>
      )}

      <div className="kgroup">
        <p className="label">Tipo</p>
        <div className="kchips">
          {USER_KINDS.map((k) => (
            <button key={k} disabled={busy} aria-pressed={tx.kind === k} onClick={() => saveKind(k)}>
              {KIND_LABEL[k]}
            </button>
          ))}
          {tx.kindLocked && (
            <button className="ghost" disabled={busy} onClick={() => saveKind(null)}>
              Voltar ao automático
            </button>
          )}
        </div>
        <p className="khelp">
          Transferência é dinheiro entre contas suas, inclusive uma que não está conectada: não conta como gasto nem receita. Investimento é aplicação ou resgate.
        </p>
      </div>

      {tx.kind === "expense" && <SplitEditor tx={tx} parts={split} reload={onSaved} />}

      <TagEditor tx={tx} tags={tags} fromPlace={tagsFromPlace} known={knownTags} reload={onSaved} />

      {tx.kind === "expense" && (
        <label className="koneoff">
          <input type="checkbox" checked={oneOff} disabled={busy} onChange={toggleOneOff} />
          Gasto pontual: conta no mês, mas fica fora da previsão do gasto do dia a dia
        </label>
      )}
      <div className="kfoot">
        {error && <p className="connect-msg">{error}</p>}
        <button className="btn-quiet" onClick={onClose} disabled={busy}>
          Fechar
        </button>
      </div>
    </div>
  );
}
