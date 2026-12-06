/**
 * Texto de tela a partir da descrição crua do banco. Não altera o ledger: o texto cru continua
 * sendo a chave de regras, busca e reconciliação. Só a tela usa o resultado.
 *
 * Formatos vistos nos dados reais (Sicredi e Nubank via MeuPluggy, 2025 a 2026):
 *   "COMPRA DEBITO MASTER CASA DO QUEIJO           CIDADE EXEMPLBR"  nome em 25 colunas fixas, cidade e país
 *   "CARTAO DEBITO|POSTO REDE EXEMPLO 38 - BR"
 *   "Compra no débito|SupermercadosBom"
 *   "PAGAMENTO PIX 12345678909 MARIA ALVES SOUZA" e "PAGAMENTO PIX|98765432100 JOAO ..."
 *   "DEBITO CONVENIOS 11444777000161 SEGURADORA EXEMPLO-PREVIDENCIA ID 10000001"
 */
export interface TxText {
  /** Nome legível: estabelecimento, pessoa ou operação. */
  title: string;
  /** Meio ou natureza, curto: "Pix enviado", "Débito", "Investimento". Null quando não dá para saber. */
  method: string | null;
}

/** Descrições curtas da demonstração e de lançamentos já escritos para pessoas. */
const FIXED: Record<string, TxText> = {
  "APPLE.COM/BILL": { title: "Apple", method: null },
  "CARTAO DEBITO|APPLE.COM/BILL - BR": { title: "Apple", method: "Débito" },
  "COMPRA DEBITO MASTER": { title: "Compra no débito", method: "Débito" },
  "PIX RECEBIDO SALARIO": { title: "Salário", method: "Pix recebido" },
  "ALUGUEL APTO 302": { title: "Aluguel", method: null },
  "VIVO FIBRA": { title: "Internet Vivo", method: null },
  "CELESC ENERGIA": { title: "Energia Celesc", method: null },
};

type Rule = { re: RegExp; method: string | null; title?: string; rest?: "person" | "merchant" | "fixed-width" };

const RULES: Rule[] = [
  { re: /^COMPRA DEBITO MASTER\s?/i, method: "Débito", rest: "fixed-width" },
  { re: /^CARTAO DEBITO\|/i, method: "Débito", rest: "merchant" },
  { re: /^COMPRA NO D[ÉE]BITO\|/i, method: "Débito", rest: "merchant" },
  { re: /^PAGAMENTO PIX[ |]/i, method: "Pix enviado", rest: "person" },
  { re: /^TRANSFER[ÊE]NCIA ENVIADA PELO PIX\|/i, method: "Pix enviado", rest: "person" },
  { re: /^RECEBIMENTO PIX[ |]/i, method: "Pix recebido", rest: "person" },
  { re: /^PIX RECEBIDO[ |]/i, method: "Pix recebido", rest: "person" },
  { re: /^DEVOLUCAO PIX[ |]/i, method: "Pix devolvido", rest: "person" },
  { re: /^TRANSFER[ÊE]NCIA RECEBIDA\|/i, method: "Transferência recebida", rest: "person" },
  { re: /^CREDITO TED CONTA SALARIO/i, method: "TED", title: "Salário" },
  { re: /^TED SALARIO\|/i, method: "TED salário", rest: "person" },
  { re: /^TED\|/i, method: "TED", rest: "person" },
  { re: /^TRANSFER[ÊE]NCIA\s+(?=\d)/i, method: "Transferência", rest: "person" },
  { re: /^D[ÉE]BITO (AUTOMATICO|CONVENIOS)[\s-]+/i, method: "Débito automático", rest: "merchant" },
  { re: /^(PAGTO FATURA|PAGAMENTO DE FATURA)/i, method: "Pagamento", title: "Fatura do cartão" },
  { re: /^PAGAMENTO RECEBIDO$/i, method: "Pagamento", title: "Fatura do cartão paga" },
  { re: /^PAGAMENTO EFETUADO\|RECEITA FED/i, method: "Pagamento", title: "DARF, Receita Federal" },
  { re: /^PAGAMENTO EFETUADO\|/i, method: "Pagamento", rest: "merchant" },
  { re: /^(APLIC|APLICA[ÇC][ÃA]O)/i, method: "Investimento", title: "Aplicação" },
  { re: /^(RESG|RESGATE)/i, method: "Investimento", title: "Resgate" },
  { re: /^D[ÉE]B(ITO)? TRANSF CC\/CI/i, method: "Investimento", title: "Para a conta de investimento" },
  { re: /^CRED TRANSF CI\/CC/i, method: "Investimento", title: "Da conta de investimento" },
  { re: /^CHEQUE ESPECIAL-?IOF/i, method: "Tarifa", title: "IOF do cheque especial" },
  { re: /^DEP DINHEIRO ATM/i, method: "Depósito", title: "Depósito em dinheiro" },
];

/** Partículas que ficam em minúscula no meio de nomes. */
const PARTICLES = new Set(["da", "de", "do", "das", "dos", "e", "em", "com", "na", "no"]);
const LEGAL = /\b(LTDA|LTD|LT|S\s?\/?\s?A|SA|ME|EIRELI|EPP|SERVICOS DE PAGAMENTO)\.?$/i;
/** Prefixos de subadquirentes e apps que não dizem nada para quem lê. */
const ACQUIRER = /^(IFD|MP|PAG|CAPPTA|SUMUP|STONE|HNA)\s*\*?\s+|^(IFD|MP)\*/i;

/**
 * Palavras comuns em nome de loja: acento que o banco tira e o fim que o corte em colunas come
 * ("COSMETI", "ALIMENT"). Só completa quando o pedaço não tem outra leitura plausível.
 */
const WORDS: Record<string, string> = {
  comercio: "Comércio",
  comerc: "Comércio",
  comerci: "Comércio",
  alimentos: "Alimentos",
  aliment: "Alimentos",
  alimen: "Alimentos",
  alim: "Alimentos",
  cosmeticos: "Cosméticos",
  cosmeti: "Cosméticos",
  cosmet: "Cosméticos",
  cosmetic: "Cosméticos",
  farmacia: "Farmácia",
  farmac: "Farmácia",
  drogaria: "Drogaria",
  servicos: "Serviços",
  servico: "Serviço",
  serv: "Serviços",
  restaurante: "Restaurante",
  restaur: "Restaurante",
  restaura: "Restaurante",
  rest: "Restaurante",
  lanchonete: "Lanchonete",
  lanchon: "Lanchonete",
  padaria: "Padaria",
  panificadora: "Panificadora",
  panif: "Panificadora",
  distribuidora: "Distribuidora",
  distrib: "Distribuidora",
  distribuid: "Distribuidora",
  combustiveis: "Combustíveis",
  combust: "Combustíveis",
  combustive: "Combustíveis",
  conveniencia: "Conveniência",
  conven: "Conveniência",
  convenienc: "Conveniência",
  eletronicos: "Eletrônicos",
  eletron: "Eletrônicos",
  informatica: "Informática",
  automoveis: "Automóveis",
  veiculos: "Veículos",
  pecas: "Peças",
  acessorios: "Acessórios",
  confeccoes: "Confecções",
  calcados: "Calçados",
  otica: "Ótica",
  academia: "Academia",
  estacionamento: "Estacionamento",
  estac: "Estacionamento",
  pizzaria: "Pizzaria",
  sorveteria: "Sorveteria",
  cafe: "Café",
  cafeteria: "Cafeteria",
  acougue: "Açougue",
  hortifruti: "Hortifrúti",
  sao: "São",
  joao: "João",
  jose: "José",
  antonio: "Antônio",
};

/** Palavras que o banco gruda no nome seguinte: "POSTOFLEX", "MERCADOLIVRE", "FARMACIAPOPULAR". */
const GLUED = /^(POSTO|FARMACIA|SUPERMERCADOS?|MERCADO|PADARIA|RESTAURANTE|LANCHERIA|DROGARIA|AUTOPOSTO)(?=[A-Z]{3,}$)/i;

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => {
      if (i > 0 && PARTICLES.has(w)) return w;
      const known = WORDS[w];
      if (known) return known;
      // Siglas de 2 ou 3 letras sem vogal (NH, RS, SH, FL) ficam em maiúscula.
      if (/^[a-z]{2,3}$/.test(w) && !/[aeiou]/.test(w)) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/** "SupermercadosBom" vira "Supermercados Bom"; só separa quando há minúscula antes. */
const splitCamel = (s: string) => s.replace(/([a-zà-ú])([A-Z])/g, "$1 $2");

function cleanName(s: string, kind: "person" | "merchant"): string {
  let x = s.trim();
  x = x.replace(/\s+-\s+BR$/i, "").replace(/\s+ID\s+\d+$/i, "");
  // Documento (CPF 11, CNPJ 14 dígitos) no começo ou no fim, inclusive em grupos "15 011 939".
  x = x.replace(/^(\d[\d .\/-]{5,})\s*/, "").replace(/\s+\d{6,}$/, "");
  if (kind === "merchant") {
    x = x.replace(ACQUIRER, "");
    x = x.replace(/\*/g, " ");
    x = x.replace(/^\d{3,}\s*/, "");
  }
  x = splitCamel(x)
    .split(/\s+/)
    .map((w) => w.replace(GLUED, "$1 "))
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
  // O banco corta o nome no limite de colunas: sobra "COMERCIO DE", "RESTAURANTE E", "GENARI D".
  for (let i = 0; i < 3; i++)
    x = x
      .replace(LEGAL, "")
      .replace(/\s+(da|de|do|das|dos|e|em|com)$/i, "")
      .replace(/\s+[A-Z]$/i, "")
      .replace(/[\s.,-]+$/, "")
      .trim();
  // Código sem espaço e longo demais para ser nome (ex.: "UT2622904570007600...").
  if (/^\S{20,}$/.test(x) && /\d{8,}/.test(x)) return "";
  if (!x) return "";
  // Texto que já veio em caixa mista foi escrito para gente: só garante a inicial maiúscula.
  const lower = (x.match(/[a-zà-ú]/g) ?? []).length;
  const upper = (x.match(/[A-ZÀ-Ú]/g) ?? []).length;
  if (lower > upper) return x.charAt(0).toUpperCase() + x.slice(1);
  return titleCase(x);
}

/** Nome que veio de outra fonte (nome fantasia da Receita, em maiúsculas): mesma limpeza da tela. */
export function titleCaseName(s: string): string {
  return cleanName(s, "merchant") || s.trim();
}

export function describeTx(raw: string): TxText {
  const s = raw.trim();
  const fixed = FIXED[s.toUpperCase()];
  if (fixed) return fixed;
  for (const r of RULES) {
    const m = r.re.exec(s);
    if (!m) continue;
    if (r.title) return { title: r.title, method: r.method };
    let rest = s.slice(m[0].length);
    if (r.rest === "fixed-width") rest = rest.slice(0, 25);
    const title = cleanName(rest, r.rest === "person" ? "person" : "merchant");
    return { title: title || titleCase(s), method: r.method };
  }
  // Compra de cartão de crédito: vem só o nome do estabelecimento ("ANTHROPIC* CLAUDE SUB").
  const title = cleanName(s, "merchant");
  return { title: title || "Lançamento sem descrição", method: null };
}

/** Rótulo de item agendado ou recorrência: a descrição limpa, mantendo o sufixo entre parênteses. */
export function describeLabel(label: string): string {
  const i = label.indexOf(" (");
  const base = i >= 0 ? label.slice(0, i) : label;
  const suffix = i >= 0 ? label.slice(i) : "";
  return describeTx(base).title + suffix;
}

const BANK_NAMES: Record<string, string> = { "Nu Pagamentos": "Nubank" };

/**
 * Nome curto de conta. O nome que o banco manda ("Nu Pagamentos S.A. - Instituição de Pagamento
 * (Conta Pré-paga)", ou "Sicredi" para corrente e poupança) não serve para distinguir contas na tela.
 */
export function shortAccountName(
  account: { id: string; name: string; type: string },
  institution: { name: string; accountIds: string[] } | undefined,
  siblings: { id: string; type: string }[],
): string {
  const bank = institution ? (BANK_NAMES[institution.name] ?? institution.name) : account.name;
  const same = siblings.filter((a) => institution?.accountIds.includes(a.id));
  const hasSavings = same.some((a) => a.type === "savings");
  switch (account.type) {
    case "credit_card":
      return `Cartão ${bank}`;
    case "savings":
      return `${bank} poupança`;
    case "investment":
      return `${bank} investimentos`;
    case "checking":
      return hasSavings ? `${bank} conta` : bank;
    default:
      return account.name;
  }
}
