/**
 * Gera o hash da senha do app e um segredo de sessão para o .env do servidor.
 * Uso: npm run password   (pede a senha sem mostrar na tela)
 */
import { randomBytes } from "node:crypto";
import { hashPassword } from "../src/server/auth.js";

async function ask(prompt: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    let data = "";
    for await (const chunk of stdin) data += chunk;
    return data.split("\n")[0]!.trim();
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let s = "";
    const on = (ch: string) => {
      if (ch === "\r" || ch === "\n") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", on);
        stdout.write("\n");
        resolve(s);
      } else if (ch === "\u0003") process.exit(130);
      else if (ch === "\u007f") s = s.slice(0, -1);
      else s += ch;
    };
    stdin.on("data", on);
  });
}

const pass = await ask("Senha (mínimo 12 caracteres): ");
if (pass.length < 12) {
  console.error("Senha curta demais. Use pelo menos 12 caracteres; uma frase funciona bem.");
  process.exit(1);
}
const again = process.stdin.isTTY ? await ask("Repita: ") : pass;
if (again !== pass) {
  console.error("As senhas não conferem.");
  process.exit(1);
}
console.log("\nCole no .env do servidor:\n");
console.log(`CFO_PASSWORD_HASH=${hashPassword(pass)}`);
console.log(`CFO_SESSION_SECRET=${randomBytes(32).toString("hex")}`);
