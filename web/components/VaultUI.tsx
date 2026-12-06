import { useEffect, useState } from "react";
import { LOCK_CHOICES, bioAvailable, bioEnabled, bioPassphrase, disableBio, enableBio, lockMinutes, setLockMinutes } from "../lock";
import { checkPassphrase, dataRepo, forget, hasToken, importBackup, listVersions, privateData, restoreVersion, savedAt, setToken, unlock, vaultRepo, type Version } from "../vault";

const fmtDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR", { weekday: "short", day: "numeric", month: "short" });

/** Tela de entrada do modo GitHub Pages: a frase-senha abre o arquivo criptografado. */
export function Unlock({ onOpen }: { onOpen: () => void }) {
  const [pass, setPass] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needToken, setNeedToken] = useState(false);
  const [tok, setTok] = useState("");
  const [bio, setBio] = useState(false);
  useEffect(() => {
    bioEnabled().then(setBio);
  }, []);
  const open = async (passphrase: string) => {
    setBusy(true);
    setError(null);
    const r = await unlock(passphrase, remember, needToken ? tok : undefined);
    setBusy(false);
    if (r.ok) onOpen();
    else {
      setError(r.error);
      if (r.needToken) setNeedToken(true);
    }
  };
  return (
    <div className="unlock">
      <form
        className="card unlock-card"
        onSubmit={async (e) => {
          e.preventDefault();
          await open(pass);
        }}
      >
        <h1>CFO pessoal</h1>
        <p className="support">Seus dados ficam criptografados no repositório. Digite a frase-senha para abrir neste aparelho.</p>
        {bio && (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={async () => {
              setError(null);
              try {
                await open(await bioPassphrase());
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Abrir com Face ID
          </button>
        )}
        <input
          type="password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          autoComplete="current-password"
          aria-label="Frase-senha"
          placeholder="Frase-senha"
          required
          autoFocus={!bio}
        />
        {needToken && (
          <input
            type="password"
            value={tok}
            onChange={(e) => setTok(e.target.value)}
            autoComplete="off"
            aria-label="Token do GitHub"
            placeholder="Token do GitHub (github_pat_…)"
            required
          />
        )}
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
          Dados de {dataRepo}
          {privateData ? " (privado)" : ""}, gravados pela última vez em {at ? new Date(at).toLocaleString("pt-BR") : "data desconhecida"}. O GitHub Actions busca dados novos a cada hora.
        </p>

        <h3>Token do GitHub</h3>
        {has ? (
          <p className="support">Configurado neste aparelho. Edições são gravadas no repositório e o botão de atualizar pede um sync na hora.</p>
        ) : (
          <>
            <p className="support">
              Sem token você só consulta. Crie em github.com, Settings, Developer settings, Fine-grained tokens:{" "}
              {privateData ? `os repositórios ${vaultRepo} e ${dataRepo}` : `só o repositório ${vaultRepo}`}, com Contents: Read and write e Actions: Read and write.
              Ele fica guardado aqui, criptografado com a chave do cofre.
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
        <LockSettings />
        {has && <Versions onRestored={onImported} />}
        {msg && (
          <p className="connect-msg" role="alert">
            {msg}
          </p>
        )}
        <div className="vault-actions">
          {has ? (
            <button
              className="btn-quiet"
              onClick={async () => {
                if (privateData && !confirm("Sem o token este aparelho não consegue mais ler os dados do repositório privado. Remover?")) return;
                await setToken(null);
                setHas(false);
              }}
            >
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

/** Versões diárias do cofre (últimos 30 dias), com restauração. */
function Versions({ onRestored }: { onRestored: () => Promise<void> }) {
  const [list, setList] = useState<Version[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => {
    setBusy("list");
    setMsg(null);
    try {
      setList(await listVersions());
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(null);
  };
  return (
    <>
      <h3>Versões anteriores</h3>
      <p className="support">O sync guarda a primeira versão de cada dia, dos últimos 30 dias. Restaurar guarda antes uma cópia da versão atual.</p>
      {list === null ? (
        <button className="btn-quiet" disabled={busy !== null} onClick={load}>
          {busy === "list" ? "Buscando…" : "Ver versões"}
        </button>
      ) : list.length === 0 ? (
        <p className="support">Nenhuma versão guardada ainda. A primeira aparece depois do próximo sync.</p>
      ) : (
        <ul className="versions">
          {list.map((v) => (
            <li key={v.name}>
              <span>
                {fmtDate(v.date)}
                {v.name.includes("antes-de-restaurar") && <small className="muted"> antes de restaurar, {v.name.slice(-8, -4).replace(/(\d\d)(\d\d)/, "$1:$2")}</small>}
              </span>
              <button
                className="btn-quiet"
                disabled={busy !== null}
                onClick={async () => {
                  if (!confirm(`Voltar os dados para a versão de ${fmtDate(v.date)}? Edições e syncs depois dela saem; o próximo sync busca de novo o que o banco tiver.`)) return;
                  setBusy(v.name);
                  setMsg(null);
                  try {
                    const r = await restoreVersion(v.name);
                    await onRestored();
                    setMsg(`Restaurado: ${r.txs} lançamentos.`);
                    setList(null);
                  } catch (e) {
                    setMsg((e as Error).message);
                  }
                  setBusy(null);
                }}
              >
                {busy === v.name ? "Restaurando…" : "Restaurar"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <p className="connect-msg" role="status">
          {msg}
        </p>
      )}
    </>
  );
}

/** Trancar sozinho e Face ID, valem só para este aparelho. */
function LockSettings() {
  const [mins, setMins] = useState(lockMinutes());
  const [bio, setBio] = useState(false);
  const [asking, setAsking] = useState(false);
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    bioEnabled().then(setBio);
  }, []);
  return (
    <>
      <h3>Trancar e Face ID</h3>
      <label className="lock-row">
        <span>Trancar depois de</span>
        <select
          value={mins ?? ""}
          onChange={(e) => {
            const v = e.target.value ? Number(e.target.value) : null;
            setLockMinutes(v);
            setMins(v);
          }}
        >
          {LOCK_CHOICES.map((m) => (
            <option key={String(m)} value={m ?? ""}>
              {m === null ? "nunca" : m === 60 ? "1 hora fora do app" : `${m} min fora do app`}
            </option>
          ))}
        </select>
      </label>
      {bioAvailable() &&
        (bio ? (
          <div className="lock-row">
            <span className="support done">Face ID ligado neste aparelho.</span>
            <button className="btn-quiet" onClick={async () => (await disableBio(), setBio(false), setMsg("Face ID desligado."))}>
              Desligar
            </button>
          </div>
        ) : asking ? (
          <form
            className="lock-row"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setMsg(null);
              try {
                if (!(await checkPassphrase(pass))) throw new Error("Frase-senha errada.");
                await enableBio(pass);
                setBio(true);
                setAsking(false);
                setMsg(mins === null ? "Face ID ligado. Escolha um tempo para trancar, senão o app abre sozinho." : "Face ID ligado.");
              } catch (err) {
                setMsg((err as Error).message);
              }
              setPass("");
              setBusy(false);
            }}
          >
            <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Frase-senha" aria-label="Frase-senha para ligar o Face ID" autoComplete="current-password" />
            <button className="btn-primary" type="submit" disabled={busy || !pass}>
              {busy ? "Ligando…" : "Ligar"}
            </button>
          </form>
        ) : (
          <button className="btn-quiet" onClick={() => setAsking(true)}>
            Abrir com Face ID
          </button>
        ))}
      <p className="support">
        Trancado, o app pede Face ID ou a frase-senha. A frase fica guardada aqui criptografada com uma chave que só o Face ID libera (passkey com PRF, iOS 18 ou mais
        novo).
      </p>
      {msg && (
        <p className="connect-msg" role="status">
          {msg}
        </p>
      )}
    </>
  );
}
