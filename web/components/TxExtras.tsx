import { useState } from "react";
import type { Tx } from "../../src/domain/types";
import type { SplitPart } from "../../src/engines/analysis";
import { CATEGORIES, categoryLabel } from "../../src/ledger/categories";
import { toInput, useSave } from "../api";
import { parseBRLInput } from "../format";
import { M } from "../privacy";

/**
 * Etiquetas livres da transação. "Só esta" ou "todas deste lugar", que vale também para as próximas
 * compras de lá. Sugere as etiquetas que você já usa.
 */
export function TagEditor({ tx, tags, fromPlace, known, reload }: { tx: Tx; tags: string[]; fromPlace: string[]; known: string[]; reload: () => Promise<void> }) {
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<"one" | "place">(fromPlace.length ? "place" : "one");
  const { busy, error, save } = useSave(reload);
  const send = (next: string[]) => save("./api/transactions/tags", { txId: tx.id, tags: next, scope });
  const add = (t: string) => {
    const v = t.trim().toLowerCase();
    if (!v || tags.includes(v)) return;
    send([...(scope === "place" ? fromPlace : tags), v]);
    setDraft("");
  };
  const current = scope === "place" ? fromPlace : tags;
  const suggestions = known.filter((k) => !current.includes(k) && (!draft || k.startsWith(draft.toLowerCase()))).slice(0, 8);
  return (
    <div className="kgroup">
      <p className="label">Etiquetas</p>
      <div className="kscope" role="radiogroup" aria-label="Etiquetas valem para">
        <label>
          <input type="radio" name={`tagscope-${tx.id}`} checked={scope === "one"} onChange={() => setScope("one")} /> Só esta
        </label>
        <label>
          <input type="radio" name={`tagscope-${tx.id}`} checked={scope === "place"} onChange={() => setScope("place")} /> Todas deste lugar, inclusive as próximas
        </label>
      </div>
      <div className="tag-row">
        {current.map((t) => (
          <button key={t} className="tag on" disabled={busy} onClick={() => send(current.filter((x) => x !== t))} aria-label={`Tirar a etiqueta ${t}`}>
            {t} ×
          </button>
        ))}
        <form
          className="tag-add"
          onSubmit={(e) => {
            e.preventDefault();
            add(draft);
          }}
        >
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="nova etiqueta" maxLength={30} disabled={busy} aria-label="Nova etiqueta" />
        </form>
      </div>
      {suggestions.length > 0 && (
        <div className="tag-row">
          {suggestions.map((t) => (
            <button key={t} className="tag" disabled={busy} onClick={() => add(t)}>
              + {t}
            </button>
          ))}
        </div>
      )}
      {scope === "one" && fromPlace.length > 0 && <p className="khelp">Este lugar já tem {fromPlace.join(", ")} por regra.</p>}
      {error && <p className="connect-msg">{error}</p>}
    </div>
  );
}

/**
 * Dividir uma compra entre categorias. As partes precisam somar o valor da compra; a última linha
 * mostra quanto falta. A divisão vale para a Análise, os limites e o resumo.
 */
export function SplitEditor({ tx, parts, reload }: { tx: Tx; parts: SplitPart[] | undefined; reload: () => Promise<void> }) {
  const total = tx.amount < 0n ? -tx.amount : tx.amount;
  const [open, setOpen] = useState(!!parts);
  const [rows, setRows] = useState<{ category: string; value: string }[]>(
    parts?.map((p) => ({ category: p.category, value: toInput(p.amount) })) ?? [
      { category: tx.categoryId ?? "outros", value: toInput(total) },
      { category: "outros", value: "" },
    ],
  );
  const { busy, error, save } = useSave(reload);
  const values = rows.map((r) => parseBRLInput(r.value) ?? 0n);
  const sum = values.reduce((s, v) => s + v, 0n);
  const left = total - sum;
  const valid = rows.length >= 2 && left === 0n && values.every((v) => v > 0n);
  const set = (i: number, patch: Partial<{ category: string; value: string }>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  if (!open)
    return (
      <div className="kgroup">
        <button className="btn-quiet" onClick={() => setOpen(true)}>
          Dividir em categorias
        </button>
      </div>
    );
  return (
    <div className="kgroup split">
      <p className="label">
        Dividir a compra de <M v={total} />
      </p>
      {rows.map((r, i) => (
        <div className="split-row" key={i}>
          <select value={r.category} onChange={(e) => set(i, { category: e.target.value })} aria-label={`Categoria da parte ${i + 1}`}>
            {CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
          <span className="money-in">
            <span>R$</span>
            <input inputMode="decimal" value={r.value} onChange={(e) => set(i, { value: e.target.value })} aria-label={`Valor da parte ${i + 1}`} />
          </span>
          {rows.length > 2 && (
            <button className="link" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label={`Tirar a parte ${i + 1}`}>
              tirar
            </button>
          )}
        </div>
      ))}
      <div className="split-foot">
        {rows.length < 6 && (
          <button className="link" onClick={() => setRows((rs) => [...rs, { category: "outros", value: left > 0n ? toInput(left) : "" }])}>
            + outra parte
          </button>
        )}
        <span className={left === 0n ? "muted" : "bad"}>
          {left === 0n ? (
            "Soma certa"
          ) : left > 0n ? (
            <>
              Faltam <M v={left} />
            </>
          ) : (
            <>
              Passou <M v={-left} />
            </>
          )}
        </span>
      </div>
      {error && <p className="connect-msg">{error}</p>}
      <div className="form-foot">
        {parts && (
          <button
            className="link bad-link"
            disabled={busy}
            onClick={() => save("./api/transactions/split", { txId: tx.id, parts: null }).then((ok) => ok && setOpen(false))}
          >
            Desfazer divisão
          </button>
        )}
        {!parts && (
          <button className="btn-quiet" onClick={() => setOpen(false)} disabled={busy}>
            Cancelar
          </button>
        )}
        <button
          className="btn-primary"
          disabled={busy || !valid}
          onClick={() => save("./api/transactions/split", { txId: tx.id, parts: rows.map((r, i) => ({ category: r.category, amount: String(values[i]) })) })}
        >
          Salvar divisão
        </button>
      </div>
      {parts && <p className="khelp">Dividida em {parts.map((p) => categoryLabel(p.category)).join(" e ")}. A categoria acima vale só quando a divisão for desfeita.</p>}
    </div>
  );
}
