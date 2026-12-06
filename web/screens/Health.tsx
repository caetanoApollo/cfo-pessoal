import type { Dashboard } from "../../src/demo/pipeline";
import { connectionProblem, consentDays, hoursSince, STALE_HOURS, type HealthConnection } from "../../src/data/health";
import { STATUS_TEXT } from "../../src/notify/plan";
import { syncLabel } from "../format";
import type { Route } from "../App";
import { privateData, vaultMode, vaultRepo } from "../vault";

const local = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return syncLabel(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`);
};

const ago = (h: number | null) => (h === null ? "nunca" : h < 1 ? "há menos de 1 hora" : h < 48 ? `há ${Math.floor(h)} h` : `há ${Math.floor(h / 24)} dias`);

function Conn({ c, now }: { c: HealthConnection; now: Date }) {
  const problem = connectionProblem(c, now);
  const days = consentDays(c, now);
  const h = hoursSince(c, now);
  return (
    <li className="health-conn">
      <div className="health-row">
        <b>{c.institution}</b>
        <span className={`pill ${problem ? "bad" : "good"}`}>{problem === "erro" ? "Com erro" : problem === "consentimento" ? "Renovar" : problem === "parado" ? "Parado" : "Em dia"}</span>
      </div>
      <dl className="health-dl">
        <dt>Banco atualizou</dt>
        <dd>{ago(h)}</dd>
        <dt>Autorização</dt>
        <dd>{days === null ? "sem data informada" : days < 0 ? "expirada" : days === 0 ? "vence hoje" : `vence em ${days} dia${days === 1 ? "" : "s"}`}</dd>
        <dt>Contas</dt>
        <dd>{c.accounts}</dd>
      </dl>
      {problem === "erro" && <p className="support">{STATUS_TEXT[c.status] ?? `Situação na Pluggy: ${c.status}.`}</p>}
      {problem === "consentimento" && <p className="support">Renove a autorização no MeuPluggy antes de vencer; depois disso as leituras voltam vazias.</p>}
      {problem === "parado" && (
        <p className="support">
          Sem dados novos há mais de {STALE_HOURS} h. Abra o MeuPluggy e atualize a conexão; se não andar, reconecte a conta.
        </p>
      )}
      {c.lastError && <p className="support muted">Último erro: {c.lastError}</p>}
    </li>
  );
}

/** Tela Saúde dos dados: bancos, syncs recentes e o que falta revisar. */
export function Health({ d, go }: { d: Dashboard; go: (r: Route, hash?: string) => void }) {
  const h = d.data.health;
  const now = new Date();
  const conns = h?.connections ?? [];
  const syncs = h?.syncs ?? [];
  const bad = conns.filter((c) => connectionProblem(c, now)).length;
  const failed = syncs.filter((s) => !s.ok).length;
  const uncategorized = d.txs.filter((t) => !t.removedAt && t.kind === "expense" && (t.categoryId ?? "outros") === "outros").length;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Saúde dos dados</h1>
        <p className="lead">
          {!h
            ? "Sem informações de sync nesta fonte de dados."
            : bad
              ? `${bad} de ${conns.length} banco${conns.length === 1 ? "" : "s"} precisa${bad === 1 ? "" : "m"} de atenção.`
              : `Todos os ${conns.length} bancos em dia.`}{" "}
          {syncs.length > 0 && `Último sync ${local(syncs[0]!.at)}${failed ? `; ${failed} dos últimos ${syncs.length} tiveram falha` : ""}.`}
        </p>
      </header>

      {vaultMode && !privateData && (
        <section className="card health-warn" aria-labelledby="h-onde">
          <h2 id="h-onde">Seus dados estão num repositório público</h2>
          <p className="support">
            O arquivo do cofre é criptografado, mas qualquer pessoa pode baixá-lo e tentar adivinhar a frase-senha sem limite de tentativas. Num repositório privado,
            só você baixa. Leva uns 10 minutos, tudo no GitHub:
          </p>
          <ol className="support">
            <li>Crie um repositório privado vazio, por exemplo cfo-dados.</li>
            <li>Crie um token fine-grained só para ele, com Contents: Read and write, e grave como secret CFO_DATA_TOKEN no ambiente github-pages do repositório do app.</li>
            <li>No repositório do app, crie a variável CFO_DATA_REPO com seu-usuario/cfo-dados.</li>
            <li>Inclua o cfo-dados no token que o app usa, com Contents: Read and write.</li>
            <li>Rode o workflow Pages e depois o Sync; abra o app, que pede a frase-senha e o token uma vez.</li>
            <li>Com os dados abrindo, apague o branch cfo-data do repositório do app.</li>
          </ol>
          <p className="support">
            Passo a passo completo na seção 9 do guia:{" "}
            <a href={`https://github.com/${vaultRepo}/blob/main/deploy/pages/README.md#9-dados-num-reposit%C3%B3rio-privado-recomendado`} target="_blank" rel="noreferrer">
              deploy/pages/README.md
            </a>
            .
          </p>
        </section>
      )}

      <div className="two">
        <section className="card" aria-labelledby="h-bancos">
          <h2 id="h-bancos">Bancos</h2>
          {conns.length ? (
            <ul className="health-list">
              {conns.map((c) => (
                <Conn key={c.id} c={c} now={now} />
              ))}
            </ul>
          ) : (
            <p className="support">Nenhum banco conectado.</p>
          )}
        </section>

        <section className="card" aria-labelledby="h-qual">
          <h2 id="h-qual">Qualidade</h2>
          <ul className="kv">
            <li>
              <span>Para revisar</span>
              {d.pending.length ? (
                <button className="btn-link inline" onClick={() => go("transacoes", "revisar")}>
                  {d.pending.length}
                </button>
              ) : (
                <b>0</b>
              )}
            </li>
            <li>
              <span>Gastos em Outros (sem categoria)</span>
              <b>{uncategorized}</b>
            </li>
            <li>
              <span>Lançamentos ambíguos</span>
              <b>{d.ambiguities.length}</b>
            </li>
            {h && (
              <>
                <li>
                  <span>Nomes fantasia achados pelo CNPJ</span>
                  <b>{h.cnpj.names}</b>
                </li>
                <li>
                  <span>CNPJs com consulta falhando</span>
                  <b>
                    {h.cnpj.failures}
                    {h.cnpj.failures > 0 && (
                      <small className="muted">
                        {" "}
                        ({Object.entries(h.cnpj.reasons)
                          .map(([k, v]) => `${v} com ${k}`)
                          .join(", ")}
                        ; {h.cnpj.waiting} esperando)
                      </small>
                    )}
                  </b>
                </li>
              </>
            )}
          </ul>
        </section>
      </div>

      {syncs.length > 0 && (
        <section className="card" aria-labelledby="h-syncs">
          <h2 id="h-syncs">Últimos syncs</h2>
          <ul className="health-syncs">
            {syncs.map((s) => (
              <li key={s.at}>
                <span className={`dot ${s.ok ? "ok" : "fail"}`} aria-hidden="true" />
                <span className="health-when">{local(s.at)}</span>
                <span className="muted">
                  {s.ok ? "ok" : "com falha"} · {s.inserted} nova{s.inserted === 1 ? "" : "s"}, {s.updated} atualizada{s.updated === 1 ? "" : "s"}
                </span>
                {s.items
                  .filter((i) => !i.ok)
                  .map((i) => (
                    <small key={i.institution} className="health-err">
                      {i.institution}: {i.error ?? i.status}
                    </small>
                  ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
