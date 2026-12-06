/**
 * Ferramentas que o assistente pode chamar para consultar os dados do usuário sob demanda, no
 * formato de tool calling da API da OpenAI (que o Ollama, o Groq e o OpenRouter também aceitam).
 *
 * Quem faz as contas é o app, em centavos e com as mesmas regras das telas. O modelo só escolhe a
 * consulta e interpreta o resultado: modelos pequenos erram soma de centenas de linhas, o banco não.
 *
 * Nunca saem: CPF, número de conta, ids da Pluggy ou descrição bruta do extrato (que pode conter
 * nome completo e documento de quem recebeu um Pix). Sai o nome tratado que a tela mostra.
 */
import type { Dashboard } from "../demo/pipeline.js";
import { formatBRL, type Cents } from "../domain/money.js";
import { monthOf } from "../domain/dates.js";
import type { Tx } from "../domain/types.js";
import { spendEntries } from "../engines/analysis.js";
import { classOf, CLASS_LABEL, portfolio, portfolioText, rateLabel, profitOf } from "../engines/investments.js";
import { CATEGORIES, categoryLabel } from "../ledger/categories.js";
import { displayName } from "../ledger/names.js";

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

const ISO = { type: "string", description: "Data no formato AAAA-MM-DD" };
const CATS = CATEGORIES.map((c) => c.key);

export const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "buscar_transacoes",
      description:
        "Lista transações do usuário num período, com filtros. Use para perguntas sobre lançamentos específicos (onde gastei, quanto paguei a X, maiores compras). Para totais, prefira resumo_por.",
      parameters: {
        type: "object",
        properties: {
          de: ISO,
          ate: ISO,
          texto: { type: "string", description: "Parte do nome do estabelecimento ou pessoa, sem diferenciar maiúsculas" },
          categoria: { type: "string", enum: CATS },
          tipo: { type: "string", enum: ["gasto", "receita", "todas"], description: "Padrão: todas" },
          etiqueta: { type: "string" },
          minimo: { type: "number", description: "Valor absoluto mínimo em reais" },
          ordem: { type: "string", enum: ["data", "valor"], description: "data (mais recentes primeiro) ou valor (maiores primeiro)" },
          limite: { type: "integer", description: "Máximo de linhas, até 100. Padrão 40" },
        },
        required: ["de", "ate"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "resumo_por",
      description:
        "Soma gastos ou receitas de um período agrupados por categoria, lugar (estabelecimento/pessoa), mês, conta ou etiqueta. Gastos já descontam estornos e respeitam compras divididas. Transferências entre contas próprias, pagamento de fatura e aplicações não contam como gasto.",
      parameters: {
        type: "object",
        properties: {
          agrupar: { type: "string", enum: ["categoria", "lugar", "mes", "conta", "etiqueta"] },
          de: ISO,
          ate: ISO,
          tipo: { type: "string", enum: ["gasto", "receita"], description: "Padrão: gasto" },
          categoria: { type: "string", enum: CATS, description: "Filtra antes de agrupar" },
          limite: { type: "integer", description: "Máximo de grupos, até 60. Padrão 20" },
        },
        required: ["agrupar", "de", "ate"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "serie_mensal",
      description: "Receita, gasto, sobra e taxa de poupança de cada mês, do mais antigo ao mais recente. Use para tendências.",
      parameters: { type: "object", properties: { meses: { type: "integer", description: "Quantos meses, até 24. Padrão 12" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "carteira",
      description: "Detalhe de cada aplicação: classe, instituição, saldo líquido, valor aplicado, rendimento, taxa contratada e vencimento.",
      parameters: { type: "object", properties: { classe: { type: "string", enum: Object.keys(CLASS_LABEL) } } },
    },
  },
  {
    type: "function",
    function: {
      name: "assinaturas",
      description: "Despesas recorrentes detectadas (streaming, academia, planos), com valor mensal, se continuam ativas e aumentos de preço.",
      parameters: { type: "object", properties: {} },
    },
  },
];

/** Rótulo curto da tela para o modelo saber o que cada ferramenta está fazendo. */
export const TOOL_STATUS: Record<string, string> = {
  buscar_transacoes: "Consultando transações",
  resumo_por: "Somando gastos",
  serie_mensal: "Lendo os meses",
  carteira: "Lendo a carteira",
  assinaturas: "Lendo as assinaturas",
};

const reais = (c: Cents) => Number(c) / 100;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const int = (v: unknown, def: number, max: number) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def;
};
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

function period(args: Record<string, unknown>, today: string): { de: string; ate: string } | string {
  const de = str(args.de);
  const ate = str(args.ate) || today;
  if (!ISO_RE.test(de) || !ISO_RE.test(ate)) return "Datas precisam estar no formato AAAA-MM-DD.";
  if (de > ate) return "A data inicial é depois da final.";
  return { de, ate };
}

/** Contexto de nomes calculado uma vez por pergunta. */
function helpers(d: Dashboard) {
  const names = d.data.names ?? {};
  const cnpj = d.data.cnpjNames ?? {};
  const tags = d.data.tags ?? {};
  const nameOf = (t: Tx) => displayName(t, names, cnpj);
  const byId = new Map(d.txs.map((t) => [t.id, t]));
  const entries = spendEntries(d.txs, nameOf, { splits: d.data.splits, tagsOf: (t) => tags[t.id] ?? [] });
  return { nameOf, byId, entries, tags };
}

export function runTool(d: Dashboard, name: string, rawArgs: unknown): string {
  const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
  const today = d.data.today;
  const h = helpers(d);
  const out = (v: unknown) => JSON.stringify(v);

  switch (name) {
    case "buscar_transacoes": {
      const p = period(args, today);
      if (typeof p === "string") return out({ erro: p });
      const texto = fold(str(args.texto));
      const cat = str(args.categoria);
      const tipo = str(args.tipo) || "todas";
      const tag = fold(str(args.etiqueta));
      const min = Number(args.minimo) > 0 ? BigInt(Math.round(Number(args.minimo) * 100)) : 0n;
      const limite = int(args.limite, 40, 100);
      const rows = d.txs.filter((t) => {
        if (t.removedAt || t.date < p.de || t.date > p.ate) return false;
        if (tipo === "gasto" && !(t.kind === "expense" || t.kind === "refund")) return false;
        if (tipo === "receita" && t.kind !== "income") return false;
        if (cat && t.categoryId !== cat) return false;
        if (min && (t.amount < 0n ? -t.amount : t.amount) < min) return false;
        if (tag && !(h.tags[t.id] ?? []).some((x) => fold(x) === tag)) return false;
        if (texto && !fold(h.nameOf(t)).includes(texto)) return false;
        return true;
      });
      const abs = (v: Cents) => (v < 0n ? -v : v);
      rows.sort((a, b) => (str(args.ordem) === "valor" ? (abs(b.amount) > abs(a.amount) ? 1 : abs(b.amount) < abs(a.amount) ? -1 : 0) : b.date.localeCompare(a.date)));
      const total = rows.reduce((s, t) => s + t.amount, 0n);
      return out({
        periodo: p,
        encontradas: rows.length,
        soma_reais: reais(total),
        mostrando: Math.min(rows.length, limite),
        transacoes: rows.slice(0, limite).map((t) => ({
          data: t.date,
          nome: h.nameOf(t),
          valor_reais: reais(t.amount),
          tipo: t.kind,
          categoria: categoryLabel(t.categoryId),
          conta: d.accountNames[t.accountId] ?? "",
          ...(t.installmentTotal ? { parcela: `${t.installmentNumber}/${t.installmentTotal}` } : {}),
          ...((h.tags[t.id] ?? []).length ? { etiquetas: h.tags[t.id] } : {}),
        })),
        observacao: "valor negativo = saída de dinheiro; positivo = entrada",
      });
    }

    case "resumo_por": {
      const p = period(args, today);
      if (typeof p === "string") return out({ erro: p });
      const by = str(args.agrupar);
      if (!["categoria", "lugar", "mes", "conta", "etiqueta"].includes(by)) return out({ erro: "agrupar inválido" });
      const tipo = str(args.tipo) === "receita" ? "receita" : "gasto";
      const cat = str(args.categoria);
      const limite = int(args.limite, 20, 60);
      const groups = new Map<string, { total: Cents; n: number }>();
      const add = (k: string, v: Cents) => {
        const g = groups.get(k) ?? { total: 0n, n: 0 };
        g.total += v;
        g.n++;
        groups.set(k, g);
      };
      if (tipo === "gasto") {
        for (const e of h.entries) {
          if (e.date < p.de || e.date > p.ate || (cat && e.category !== cat)) continue;
          const t = h.byId.get(e.txId);
          const keys =
            by === "categoria"
              ? [categoryLabel(e.category)]
              : by === "lugar"
                ? [t ? h.nameOf(t) : e.who]
                : by === "mes"
                  ? [monthOf(e.date)]
                  : by === "conta"
                    ? [t ? (d.accountNames[t.accountId] ?? "") : ""]
                    : e.tags.length
                      ? e.tags
                      : ["(sem etiqueta)"];
          for (const k of keys) add(k, e.value);
        }
      } else {
        for (const t of d.txs) {
          if (t.removedAt || t.kind !== "income" || t.date < p.de || t.date > p.ate || (cat && t.categoryId !== cat)) continue;
          const tg = h.tags[t.id] ?? [];
          const keys =
            by === "categoria"
              ? [categoryLabel(t.categoryId)]
              : by === "lugar"
                ? [h.nameOf(t)]
                : by === "mes"
                  ? [monthOf(t.date)]
                  : by === "conta"
                    ? [d.accountNames[t.accountId] ?? ""]
                    : tg.length
                      ? tg
                      : ["(sem etiqueta)"];
          for (const k of keys) add(k, t.amount);
        }
      }
      const list = [...groups.entries()].map(([k, g]) => ({ grupo: k, total_reais: reais(g.total), lancamentos: g.n }));
      if (by === "mes") list.sort((a, b) => a.grupo.localeCompare(b.grupo));
      else list.sort((a, b) => b.total_reais - a.total_reais);
      const total = [...groups.values()].reduce((s, g) => s + g.total, 0n);
      return out({
        periodo: p,
        tipo,
        agrupado_por: by,
        total_reais: by === "etiqueta" ? undefined : reais(total),
        grupos: list.slice(0, limite),
        ...(list.length > limite ? { outros_grupos: list.length - limite } : {}),
        ...(p.ate >= monthOf(today) + "-01" ? { aviso: `o mês ${monthOf(today)} ainda está em andamento` } : {}),
      });
    }

    case "serie_mensal": {
      const n = int(args.meses, 12, 24);
      return out(
        d.months.slice(-n).map((m) => ({
          mes: m.month,
          receita_reais: reais(m.income),
          gasto_reais: reais(m.spent),
          sobra_reais: reais(m.net),
          taxa_poupanca: m.savingsRate === null ? null : Math.round(m.savingsRate * 1000) / 10,
          ...(m.month === monthOf(today) ? { em_andamento: true } : {}),
        })),
      );
    }

    case "carteira": {
      const list = (d.data.investments ?? []).filter((i) => !str(args.classe) || classOf(i) === str(args.classe));
      if (!list.length) return out({ aplicacoes: [], observacao: "nenhuma aplicação lida (ou nenhuma nessa classe)" });
      const p = portfolio(list, today);
      return out({
        resumo: portfolioText(p, formatBRL),
        aplicacoes: list.map((i) => {
          const pr = profitOf(i);
          return {
            nome: i.name,
            classe: CLASS_LABEL[classOf(i)],
            instituicao: i.institution,
            saldo_liquido_reais: reais(i.balance),
            aplicado_reais: i.invested === null ? null : reais(i.invested),
            rendimento_reais: pr ? reais(pr.value) : null,
            rendimento_estimado: pr ? pr.estimated : null,
            taxa: rateLabel(i),
            vencimento: i.dueDate,
          };
        }),
      });
    }

    case "assinaturas":
      return out(
        d.subscriptions.map((s) => ({
          nome: s.label,
          mensal_reais: reais(s.monthly),
          ativa: s.active,
          ultima_cobranca: s.lastDate,
          ...(s.increase ? { aumento: { de_reais: reais(s.increase.from), para_reais: reais(s.increase.to), desde: s.increase.since } } : {}),
        })),
      );

    default:
      return out({ erro: `ferramenta desconhecida: ${name}` });
  }
}
