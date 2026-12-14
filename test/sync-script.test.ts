import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const script = resolve("deploy/pages/sync.sh");
// Identidade fixa: no CI não há user.name configurado.
const ID = { GIT_AUTHOR_NAME: "teste", GIT_AUTHOR_EMAIL: "teste@exemplo.com", GIT_COMMITTER_NAME: "teste", GIT_COMMITTER_EMAIL: "teste@exemplo.com" };
process.env = { ...process.env, ...ID };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Repositório "público" com o script, um remoto bare e um falso sync que acrescenta uma linha. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "cfo-sync-"));
  const pub = join(root, "pub.git");
  const data = join(root, "data.git");
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "--bare", pub]);
  execFileSync("git", ["init", "-q", "--bare", data]);
  execFileSync("git", ["init", "-q", work]);
  git(work, "remote", "add", "origin", pub);
  const fake = join(root, "fake-sync.sh");
  writeFileSync(fake, '#!/usr/bin/env bash\necho "v$(date +%s%N)" >> "$1"\n');
  chmodSync(fake, 0o755);
  const run = (env: Record<string, string> = {}) =>
    execFileSync("bash", [script], { cwd: work, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: root, SYNC_CMD: fake, ...env } });
  return { root, pub, data, work, run };
}

describe("deploy/pages/sync.sh", () => {
  it("grava o cofre e uma versão por dia em history/", () => {
    const s = setup();
    s.run();
    s.run();
    const files = git(s.pub, "ls-tree", "-r", "--name-only", "cfo-data").split("\n");
    expect(files[0]).toBe("cfo.enc");
    expect(files.filter((f) => f.startsWith("history/"))).toHaveLength(1);
    // A versão do dia é a primeira gravada; o cofre atual já tem as duas linhas.
    expect(git(s.pub, "show", "cfo-data:cfo.enc").split("\n")).toHaveLength(2);
    const hist = files.find((f) => f.startsWith("history/"))!;
    expect(git(s.pub, "show", `cfo-data:${hist}`).split("\n")).toHaveLength(1);
    // Sem histórico do git: um commit só.
    expect(git(s.pub, "rev-list", "--count", "cfo-data")).toBe("1");
  });

  it("descarta versões com mais de 30 dias", () => {
    const s = setup();
    s.run();
    // Planta uma versão velha no branch.
    const tree = git(s.pub, "rev-parse", "cfo-data^{tree}");
    const entries = execFileSync("git", ["ls-tree", tree], { cwd: s.pub, encoding: "utf8" });
    const hist = git(s.pub, "rev-parse", "cfo-data:history");
    const histEntries = execFileSync("git", ["ls-tree", hist], { cwd: s.pub, encoding: "utf8" });
    const blob = histEntries.split("\t")[0]!.split(" ")[2]!;
    const newHist = execFileSync("git", ["mktree"], { cwd: s.pub, input: `${histEntries}100644 blob ${blob}\t2020-01-01.enc\n`, encoding: "utf8" }).trim();
    const root = execFileSync("git", ["mktree"], { cwd: s.pub, input: entries.replace(hist, newHist), encoding: "utf8" }).trim();
    const commit = execFileSync("git", ["commit-tree", root, "-m", "x"], { cwd: s.pub, encoding: "utf8" }).trim();
    git(s.pub, "update-ref", "refs/heads/cfo-data", commit);
    s.run();
    expect(git(s.pub, "ls-tree", "-r", "--name-only", "cfo-data")).not.toContain("2020-01-01");
  });

  it("leva o cofre e o histórico para o repositório de dados na primeira vez", () => {
    const s = setup();
    s.run();
    const before = git(s.pub, "show", "cfo-data:cfo.enc");
    s.run({ CFO_DATA_REPO: "dono/dados", CFO_DATA_TOKEN: "x", SYNC_DATA_REMOTE: s.data });
    const moved = git(s.data, "show", "cfo-data:cfo.enc");
    expect(moved.startsWith(before)).toBe(true);
    expect(moved.split("\n")).toHaveLength(2);
    expect(git(s.data, "ls-tree", "-r", "--name-only", "cfo-data")).toContain("history/");
    // Depois disso lê só do repositório de dados.
    s.run({ CFO_DATA_REPO: "dono/dados", CFO_DATA_TOKEN: "x", SYNC_DATA_REMOTE: s.data });
    expect(git(s.data, "show", "cfo-data:cfo.enc").split("\n")).toHaveLength(3);
    expect(git(s.pub, "show", "cfo-data:cfo.enc")).toBe(before);
  });

  it("publica o resumo do widget no branch cfo-resumo do repositório público", () => {
    const s = setup();
    const fake = join(s.root, "fake-resumo.sh");
    writeFileSync(fake, '#!/usr/bin/env bash\necho "v" >> "$1"\necho \'{"v":1}\' > "$SUMMARY_FILE"\n');
    chmodSync(fake, 0o755);
    s.run({ SYNC_CMD: fake, CFO_DATA_REPO: "dono/dados", CFO_DATA_TOKEN: "x", SYNC_DATA_REMOTE: s.data });
    expect(git(s.pub, "ls-tree", "-r", "--name-only", "cfo-resumo")).toBe("resumo.json");
    expect(git(s.pub, "show", "cfo-resumo:resumo.json")).toBe('{"v":1}');
    s.run({ SYNC_CMD: fake, CFO_DATA_REPO: "dono/dados", CFO_DATA_TOKEN: "x", SYNC_DATA_REMOTE: s.data });
    expect(git(s.pub, "rev-list", "--count", "cfo-resumo")).toBe("1");
    // O cofre não vai para o branch do resumo.
    expect(git(s.data, "ls-tree", "-r", "--name-only", "cfo-data")).toContain("cfo.enc");
  });

  it("sem resumo, não cria o branch cfo-resumo", () => {
    const s = setup();
    s.run();
    expect(() => git(s.pub, "rev-parse", "--verify", "-q", "cfo-resumo")).toThrow();
  });

  it("recusa repositório de dados sem token", () => {
    const s = setup();
    expect(() => s.run({ CFO_DATA_REPO: "dono/dados" })).toThrow();
  });
});
