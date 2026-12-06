import { useState } from "react";
import type { Dashboard } from "../../../src/demo/pipeline";
import { useSave, toInput } from "../../api";
import { parseBRLInput } from "../../format";
import { M } from "../../privacy";

/**
 * Reserva mínima: o saldo que o Livre e a projeção nunca deixam furar. Gravada no mesmo lugar que
 * o npm run config -- reserva usa, então vale para o app local e para o GitHub Pages.
 */
export function Reserve({ d, live, reload, defined }: { d: Dashboard; live: boolean; reload: () => Promise<void>; defined: boolean }) {
  const [editing, setEditing] = useState(!defined && live);
  const [value, setValue] = useState(defined ? toInput(d.data.reserve) : "");
  const { busy, error, save } = useSave(reload);
  const cents = parseBRLInput(value);
  const valid = cents !== null && cents >= 0n;

  return (
    <article className="card" aria-labelledby="reserve-h" id="reserva">
      <div className="card-head">
        <h2 id="reserve-h">Reserva mínima</h2>
        {live && !editing && (
          <button className="btn-quiet" onClick={() => setEditing(true)}>
            Alterar
          </button>
        )}
      </div>
      {!editing ? (
        <p className="support">
          {defined ? (
            <>
              <M v={d.data.reserve} /> ficam sempre na conta. O Livre e a projeção contam a partir desse valor.
            </>
          ) : (
            "Ainda não definida: o app considera R$ 0, então o Livre pode sugerir gastar tudo."
          )}
          {!live && " Para alterar, abra pelo servidor local ou adicione o token no Cofre."}
        </p>
      ) : (
        <form
          className="goal-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (valid && (await save("./api/settings/reserve", { amount: cents!.toString() }))) setEditing(false);
          }}
        >
          <p className="support">O saldo que você não quer ver abaixo disso em nenhum dia. O Livre só mostra o que sobra acima dele.</p>
          <label>
            <span className="label">Valor</span>
            <span className="money-in">
              <span>R$</span>
              <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="1.000" autoFocus />
            </span>
          </label>
          {error && (
            <p className="connect-msg" role="alert">
              {error}
            </p>
          )}
          <div className="form-foot">
            {defined && (
              <button type="button" className="btn-quiet" onClick={() => setEditing(false)} disabled={busy}>
                Cancelar
              </button>
            )}
            <button type="submit" className="btn-primary" disabled={busy || !valid}>
              {busy ? "Salvando…" : "Salvar reserva"}
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
