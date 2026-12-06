import { describeLabel } from "../src/ledger/describe";
import { dayMonth } from "./format";

/** Rótulo de agenda, recorrência ou maior gasto, limpo para leitura. */
export const prettyLabel = (s: string) => describeLabel(s);

/** Datas ISO dentro de avisos viram "5 jan", como no resto do app. */
export const humanize = (w: string) => w.replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (iso) => dayMonth(iso));

/**
 * Aviso que pede ação sua (reconectar, sincronizar, configurar) vai para a faixa.
 * O resto é nota técnica de cálculo e fica recolhido atrás de um botão.
 */
export const needsAction = (w: string) => /desatualizados|conexão em|reconect|consentimento|expira|autoriza|falhou|não definida/i.test(w);
