import { useState } from "react";
import type { Dashboard } from "../../../src/demo/pipeline";
import { goalPlan, type Goal } from "../../../src/engines/plans";
import { addMonths } from "../../../src/domain/dates";
import { useSave, toInput } from "../../api";
import { dayMonth, parseBRLInput } from "../../format";
import { M } from "../../privacy";

/**
 * Metas com data. Cada meta diz quanto guardar por mês; esse valor entra na projeção no dia 1 de
 * cada mês, então o Livre já mostra o que sobra depois de guardar.
 */
export function Goals({ d, live, reload }: { d: Dashboard; live: boolean; reload: () => Promise<void> }) {
  const goals = (d.data.goals ?? []).map((g) => goalPlan(g, d.data.today)).sort((a, b) => a.due.localeCompare(b.due));
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const monthlyTotal = goals.filter((g) => !g.done && !g.late).reduce((s, g) => s + g.monthly, 0n);

  return (
    <article className="card goals" aria-labelledby="goals-h">
      <div className="card-head">
        <h2 id="goals-h">Metas</h2>
        {live && editing === null && (
          <button className="btn-quiet" onClick={() => setEditing("new")}>
            Nova meta
          </button>
        )}
      </div>
      {goals.length === 0 && editing === null && (
        <p className="support">
          Uma meta tem valor e data: reserva de emergência, moto, som do carro. O app calcula quanto guardar por mês e já desconta isso do Livre.
          {!live && " Para criar, abra pelo servidor local (npm run start)."}
        </p>
      )}
      {goals.length > 0 && (
        <p className="support">
          Guardar <M v={monthlyTotal} /> por mês cobre todas. Esse valor já sai do Livre no dia 1.
        </p>
      )}
      <ul className="goal-list">
        {goals.map((g) =>
          editing === g.id ? (
            <li key={g.id}>
              <GoalForm goal={g} today={d.data.today} reload={reload} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={g.id} className={g.late ? "late" : g.done ? "done" : ""}>
              <div className="goal-top">
                <span className="goal-name">{g.name}</span>
                <span className="goal-amt">
                  <M v={g.saved} /> <span className="muted">de</span> <M v={g.target} />
                </span>
              </div>
              <span className="goal-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(g.progress * 100)}>
                <i style={{ width: `${Math.max(2, g.progress * 100)}%` }} />
              </span>
              <div className="goal-meta">
                <span>
                  {g.done ? (
                    "Meta atingida"
                  ) : g.late ? (
                    <>
                      A data ({dayMonth(g.due)} de {g.due.slice(0, 4)}) passou e faltam <M v={g.remaining} />
                    </>
                  ) : (
                    <>
                      <M v={g.monthly} /> por mês, {g.monthsLeft === 1 ? "1 mês" : `${g.monthsLeft} meses`}, até {dayMonth(g.due)} de {g.due.slice(0, 4)}
                    </>
                  )}
                </span>
                {live && (
                  <button className="link" onClick={() => setEditing(g.id)}>
                    Editar
                  </button>
                )}
              </div>
            </li>
          ),
        )}
        {editing === "new" && (
          <li>
            <GoalForm today={d.data.today} reload={reload} onDone={() => setEditing(null)} />
          </li>
        )}
      </ul>
    </article>
  );
}

function GoalForm({ goal, today, reload, onDone }: { goal?: Goal; today: string; reload: () => Promise<void>; onDone: () => void }) {
  const [name, setName] = useState(goal?.name ?? "");
  const [target, setTarget] = useState(goal ? toInput(goal.target) : "");
  const [saved, setSaved] = useState(goal ? toInput(goal.saved) : "0");
  const [due, setDue] = useState<string>(goal?.due ?? addMonths(today, 12));
  const { busy, error, save } = useSave(reload);
  const t = parseBRLInput(target);
  const s = parseBRLInput(saved) ?? 0n;
  const valid = name.trim() && t && t > 0n && due > today;
  const preview = valid ? goalPlan({ id: "x", name, target: t!, saved: s, due }, today) : null;

  return (
    <form
      className="goal-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        if (await save("./api/goals", { id: goal?.id, name: name.trim(), target: String(t), saved: String(s), due })) onDone();
      }}
    >
      <label>
        <span className="label">Nome</span>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Reserva de emergência" autoFocus />
      </label>
      <div className="row3">
        <label>
          <span className="label">Valor da meta</span>
          <span className="money-in">
            <span>R$</span>
            <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="10.000" />
          </span>
        </label>
        <label>
          <span className="label">Já guardado</span>
          <span className="money-in">
            <span>R$</span>
            <input inputMode="decimal" value={saved} onChange={(e) => setSaved(e.target.value)} />
          </span>
        </label>
        <label>
          <span className="label">Até</span>
          <input type="date" min={today} value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      {preview && (
        <p className="support">
          {preview.done ? (
            "Já atingida com o valor guardado."
          ) : (
            <>
              Guardar <M v={preview.monthly} /> por mês durante {preview.monthsLeft === 1 ? "1 mês" : `${preview.monthsLeft} meses`}.
            </>
          )}
        </p>
      )}
      {error && <p className="connect-msg">{error}</p>}
      <div className="form-foot">
        {goal && (
          <button
            type="button"
            className="link bad-link"
            disabled={busy}
            onClick={async () => {
              if (confirm(`Apagar a meta ${goal.name}?`) && (await save("./api/goals", { id: goal.id, remove: true }))) onDone();
            }}
          >
            Apagar
          </button>
        )}
        <button type="button" className="btn-quiet" onClick={onDone} disabled={busy}>
          Cancelar
        </button>
        <button type="submit" className="btn-primary" disabled={busy || !valid}>
          {goal ? "Salvar" : "Criar meta"}
        </button>
      </div>
    </form>
  );
}
