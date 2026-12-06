import { useEffect, useState } from "react";
import type { Dashboard } from "../../src/demo/pipeline";
import { DEFAULT_PUSH_PREFS, type PushPrefs } from "../../src/notify/store";
import { postJSON } from "../api";
import { currentDeviceId, disablePush, enablePush, permission, pushSupport } from "../notify";
import { vaultMode } from "../vault";

const PREFS: { key: keyof PushPrefs; label: string; hint: string }[] = [
  { key: "gastos", label: "Gastos novos", hint: "Cada compra que chega do banco, com quanto ainda dá para gastar hoje." },
  { key: "resumo", label: "Resumo da manhã", hint: "Quanto dá para gastar no dia e o que vence hoje ou amanhã." },
  { key: "alertas", label: "Alertas", hint: "Banco com erro, autorização perto de vencer, dados parados há mais de 36 h, conta de R$ 50 ou mais vencendo em até 2 dias, limite estourado, saldo abaixo da reserva." },
  { key: "valores", label: "Mostrar valores", hint: "Desligado, o aviso não mostra quantias na tela bloqueada." },
];

const fmt = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "short" });

/** Painel das notificações no celular: ligar neste aparelho, escolher os avisos, ver os aparelhos. */
export function NotifyPanel({ d, reload, onClose, onSyncNow }: { d: Dashboard; reload: () => Promise<void>; onClose: () => void; onSyncNow?: () => void }) {
  const info = d.data.push;
  const prefs = info?.prefs ?? DEFAULT_PUSH_PREFS;
  const devices = info?.devices ?? [];
  const support = pushSupport();
  const [mine, setMine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    currentDeviceId().then(setMine).catch(() => setMine(null));
  }, [d]);
  const on = !!mine && devices.some((x) => x.id === mine) && permission() === "granted";

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      await reload();
      if (ok) setMsg(ok);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vault-backdrop" onClick={onClose}>
      <div className="card vault-panel notify-panel" role="dialog" aria-modal="true" aria-labelledby="notify-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="notify-title">Notificações</h2>
        <p className="support">
          {vaultMode
            ? "Os avisos saem no sync do GitHub Actions, a cada hora. O MeuPluggy atualiza os bancos uma vez por dia, então os gastos chegam com esse atraso."
            : "Os avisos saem quando este servidor sincroniza com o banco."}
        </p>

        <div className="notify-device">
          {support === "ios-install" ? (
            <p className="support">
              No iPhone, as notificações só funcionam com o app instalado: no Safari, toque em Compartilhar, depois em Adicionar à Tela de Início, e abra o CFO por
              lá.
            </p>
          ) : support === "unsupported" ? (
            <p className="support">Este navegador não recebe notificações.</p>
          ) : on ? (
            <>
              <p className="support done">Ligadas neste aparelho.</p>
              <button className="btn-quiet" disabled={busy} onClick={() => run(disablePush, "Desligadas neste aparelho.")}>
                Desligar aqui
              </button>
            </>
          ) : (
            <button
              className="btn-primary"
              disabled={busy}
              onClick={() =>
                run(
                  enablePush,
                  vaultMode
                    ? "Ligadas. O aviso de teste chega no próximo sync; toque em Enviar teste agora para pedir o sync."
                    : "Ligadas. O aviso de teste chega no próximo sync.",
                )
              }
            >
              {busy ? "Ligando…" : "Ativar neste aparelho"}
            </button>
          )}
          {on && vaultMode && onSyncNow && (
            <button className="btn-quiet" disabled={busy} onClick={onSyncNow}>
              Enviar teste agora
            </button>
          )}
        </div>

        <h3>O que avisar</h3>
        <ul className="notify-prefs">
          {PREFS.map((p) => (
            <li key={p.key}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={prefs[p.key]}
                  disabled={busy}
                  onChange={(e) => run(() => postJSON("./api/notify/prefs", { [p.key]: e.target.checked }))}
                />
                <span>
                  <b>{p.label}</b>
                  <small>{p.hint}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>

        {devices.length > 0 && (
          <>
            <h3>Aparelhos</h3>
            <ul className="notify-devices">
              {devices.map((x) => (
                <li key={x.id}>
                  <span>
                    {x.label}
                    {x.id === mine && <span className="muted"> (este)</span>}
                    <small>desde {fmt(x.addedAt)}</small>
                  </span>
                  <button className="btn-quiet" disabled={busy} onClick={() => run(() => postJSON("./api/notify/unsubscribe", { id: x.id }), "Aparelho removido.")}>
                    Remover
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {msg && (
          <p className="connect-msg" role="status">
            {msg}
          </p>
        )}
        <div className="vault-actions">
          <button className="btn-quiet" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
