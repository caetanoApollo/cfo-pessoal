import { useState } from "react";
import { forget, hasToken, importBackup, savedAt, setToken, unlock, vaultRepo } from "../vault";

/** Tela de entrada do modo GitHub Pages: a frase-senha abre o arquivo criptografado. */
export function Unlock({ onOpen }: { onOpen: () => void }) {
  const [pass, setPass] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="unlock">
      <form
        className="card unlock-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const r = await unlock(pass, remember);
          setBusy(false);
          if (r.ok) onOpen();
          else setError(r.error);
        }}
      >
        <h1>CFO pessoal</h1>
        <p className="support">Seus dados ficam criptografados no repositório. Digite a frase-senha para abrir neste aparelho.</p>
        <input
          type="password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          autoComplete="current-password"
          aria-label="Frase-senha"
          placeholder="Frase-senha"
          required
          autoFocus
        />
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Lembrar neste aparelho
        </label>
        {error && (
          <p className="connect-msg" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" type="submit" disabled={busy || !pass}>
          {busy ? "Abrindo…" : "Abrir"}
        </button>
        <p className="support fine">
          A frase-senha não sai deste aparelho. "Lembrar" guarda só a chave derivada dela, sem como ser copiada. Use em aparelho que só você usa.
        </p>
      </form>
    </div>
  );
}

/** Painel do cofre: token para gravar edições e pedir sync, e trancar o aparelho. */
export function VaultPanel({ onClose, onImported }: { onClose: () => void; onImported: () => Promise<void> }) {
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [has, setHas] = useState(hasToken());
  const [busy, setBusy] = useState(false);
  const at = savedAt();
  return (
    <div className="vault-backdrop" onClick={onClose}>
      <div className="card vault-panel" role="dialog" aria-modal="true" aria-labelledby="vault-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="vault-title">Cofre</h2>
        <p className="support">
          Dados de {vaultRepo}, gravados pela última vez em {at ? new Date(at).toLocaleString("pt-BR") : "data desconhecida"}. O GitHub Actions busca dados novos a cada 3 horas.
        </p>

        <h3>Token do GitHub</h3>
        {has ? (
          <p className="support">Configurado neste aparelho. Edições são gravadas no repositório e o botão de atualizar pede um sync na hora.</p>
        ) : (
          <>
            <p className="support">
              Sem token você só consulta. Crie em github.com, Settings, Developer settings, Fine-grained tokens: só o repositório {vaultRepo}, com Contents: Read
              and write e Actions: Read and write. Ele fica guardado aqui, criptografado com a chave do cofre.
            </p>
            <input type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="github_pat_…" aria-label="Token do GitHub" autoComplete="off" />
          </>
        )}
        {has && (
          <>
            <h3>Trazer os dados do computador</h3>
            <p className="support">
              Substitui o que está aqui pelo banco do seu computador, com salário, recorrências confirmadas, tipos e nomes que você ajustou lá. No computador, rode{" "}
              <code>npm run vault -- backup cfo-backup.json.gz</code> e escolha o arquivo. Depois apague o arquivo: ele não é criptografado.
            </p>
            <label className="btn-quiet file-pick">
              {busy ? "Gravando…" : "Escolher backup"}
              <input
                type="file"
                accept=".gz,.json,application/gzip,application/json"
                disabled={busy}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f || !confirm("Substituir os dados do cofre pelo backup? O que foi editado só aqui se perde.")) return;
                  setBusy(true);
                  setMsg(null);
                  try {
                    const r = await importBackup(f);
                    await onImported();
                    setMsg(`Backup gravado: ${r.txs} lançamentos.`);
                  } catch (err) {
                    setMsg((err as Error).message);
                  }
                  setBusy(false);
                }}
              />
            </label>
          </>
        )}
        {msg && (
          <p className="connect-msg" role="alert">
            {msg}
          </p>
        )}
        <div className="vault-actions">
          {has ? (
            <button className="btn-quiet" onClick={async () => (await setToken(null), setHas(false))}>
              Remover token
            </button>
          ) : (
            <button
              className="btn-primary"
              disabled={!value.trim() || busy}
              onClick={async () => {
                setBusy(true);
                const err = await setToken(value);
                setBusy(false);
                setMsg(err);
                if (!err) {
                  setValue("");
                  setHas(true);
                }
              }}
            >
              {busy ? "Conferindo…" : "Salvar token"}
            </button>
          )}
          <button
            className="btn-quiet"
            onClick={async () => {
              await forget();
              location.reload();
            }}
          >
            Trancar este aparelho
          </button>
          <button className="btn-quiet" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
