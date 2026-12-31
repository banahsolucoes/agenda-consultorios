import { chaveTelefone } from "@/lib/whatsapp/leadsPlanilha";
import { normalizarTelefoneE164, telefoneMetaE164 } from "@/lib/whatsapp/telefone";

// Reconhecer quem já comprou o curso Voz Exponencial (ARCHITECTURE.md §10.36).
// Regras puras: acha as colunas pelo cabeçalho e procura o telefone. A leitura
// da planilha (com cache e timeout) fica em alunosCursoSheets.ts.

export type AlunoDoCurso =
  | { situacao: "sim"; nome: string | null; pedido: string | null }
  | { situacao: "nao" }
  | { situacao: "nao_sei" };

export const ALUNO_NAO_SEI: AlunoDoCurso = { situacao: "nao_sei" };

export interface VendaCurso {
  chaves: string[]; // chaveTelefone de cada coluna de telefone preenchida
  nome: string | null;
  pedido: string | null;
  paga: boolean; // status de venda paga (ou planilha sem coluna de status)
  desfeita: boolean; // reembolsada, cancelada ou com valor estornado
  data: number | null; // só para ordenar
}

function texto(v: unknown): string {
  return v === null || v === undefined ? "" : String(v).replace(/\s+/g, " ").trim();
}

function chave(v: unknown): string {
  return texto(v)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Colunas de controle de envio ("WhatsApp enviado", "Status do e-mail") não são
// o telefone nem o status da venda.
const CONTROLE_DE_ENVIO = /\b(enviad[oa]|envio|mensagem|msg|erro|modelo|template)\b/;

export interface ColunasVendas {
  telefones: number[];
  nome: number;
  pedido: number;
  status: number[];
  estornado: number[]; // valor em reais devolvido, não é status
  data: number;
}

// Posição das colunas pelo cabeçalho; null se não há coluna de telefone.
export function acharColunasVendas(cabecalho: unknown[]): ColunasVendas | null {
  const nomes = Array.from(cabecalho, chave);
  const todas = (sim: RegExp, nao: RegExp) => nomes.flatMap((n, i) => (sim.test(n) && !nao.test(n) ? [i] : []));
  const controle = CONTROLE_DE_ENVIO.source;
  const naoTelefone = new RegExp(`${controle}|\\b(status|situacao|data)\\b`);
  // Na planilha real, "WhatsApp" é controle de envio ("Enviado 30/12 10:14"): só
  // vale como telefone se não houver outra coluna.
  let telefones = todas(/\b(telefone|celular|fone|phone|tel)\b/, naoTelefone);
  if (telefones.length === 0) telefones = todas(/\b(whatsapp|whats)\b/, naoTelefone);
  if (telefones.length === 0) return null;
  const primeira = (lista: number[]) => lista[0] ?? -1;
  return {
    telefones,
    nome: primeira(todas(/^(nome|cliente|comprador|compradora|aluno|aluna)\b/, /\b(produto|curso|e mail|email|telefone|celular|id)\b/)),
    pedido: primeira(todas(/\b(pedido|transacao|order)\b/, /\b(status|situacao|data|valor|total|hora)\b/)),
    status: todas(/\b(status|situacao)\b/, new RegExp(`${controle}|\\b(whatsapp|e mail|email|acesso)\\b`)),
    estornado: todas(/\b(estornad[oa]|estorno|reembolsad[oa])\b/, /\b(status|situacao|data|motivo)\b/),
    data: primeira(todas(/^(data|criado em|date)\b/, new RegExp(`${controle}|\\b(nascimento|reembolso|cancelamento)\\b`))),
  };
}

// Só o status inteiro vale: "Não paga", "Aguardando ser paga", "Pendente",
// "Cartão recusado", "Abandonou o checkout" e vazio não contam. Quem só pediu o
// reembolso ainda é aluno.
export function vendaPaga(status: unknown): boolean {
  return /^((venda|compra|pagamento) )?(paga|pago|aprovad[oa]|paid|approved)$|^reembolso solicitado$/.test(chave(status));
}

// Valor em reais maior que zero: número ou texto ("R$ 0,00", "R$ 1.197,00", "197.00").
export function temValor(v: unknown): boolean {
  if (typeof v === "number") return v !== 0;
  return /[1-9]/.test(texto(v));
}

// Venda já desfeita. "Reembolso solicitado" ainda não é.
export function vendaDesfeita(status: unknown): boolean {
  return /\b(reembolsad[oa]|cancelad[oa]|estornad[oa]|refunded|cancell?ed|voided|chargeback)\b/.test(chave(status));
}

// Data como número comparável: serial do Sheets, "dd/mm/aaaa [hh:mm]" ou ISO.
function dataComparavel(v: unknown): number | null {
  if (typeof v === "number") return v;
  const t = texto(v);
  const br = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\D+(\d{1,2}):(\d{2}))?/);
  const ms = br ? Date.UTC(+br[3], +br[2] - 1, +br[1], +(br[4] ?? 0), +(br[5] ?? 0)) : Date.parse(t);
  return Number.isFinite(ms) ? ms / 86_400_000 + 25_569 : null; // mesma escala do serial
}

const LINHAS_PARA_ACHAR_CABECALHO = 5;

// Linhas de uma aba (com cabeçalho) → vendas; null se não há coluna de telefone.
export function lerVendas(valores: unknown[][]): VendaCurso[] | null {
  for (let i = 0; i < Math.min(valores.length, LINHAS_PARA_ACHAR_CABECALHO); i++) {
    const c = acharColunasVendas(valores[i] ?? []);
    if (!c) continue;
    // Vai para o system prompt: uma linha só e tamanho limitado.
    const curto = (l: unknown[], col: number) => (col < 0 ? null : Array.from(texto(l[col])).slice(0, 80).join("") || null);
    return valores.slice(i + 1).map((l) => ({
      chaves: c.telefones.flatMap((t) => {
        const e164 = normalizarTelefoneE164(texto(l[t]));
        return e164 ? [chaveTelefone(e164)] : [];
      }),
      nome: curto(l, c.nome),
      pedido: curto(l, c.pedido),
      paga: c.status.length === 0 || c.status.some((s) => vendaPaga(l[s])),
      desfeita: c.status.some((s) => vendaDesfeita(l[s])) || c.estornado.some((e) => temValor(l[e])),
      data: c.data < 0 ? null : dataComparavel(l[c.data]),
    }));
  }
  return null;
}

// Procura o telefone (formato da Meta) entre as vendas que valem. Com mais de
// uma, usa a mais recente (sem data, a última da planilha). Tentativas não pagas
// não atrapalham uma venda paga. Um pedido com uma
// linha desfeita não vale, mesmo que outra linha dele esteja como paga.
export function procurarAluno(vendas: VendaCurso[], telefoneMeta: string): AlunoDoCurso {
  const e164 = telefoneMetaE164(telefoneMeta);
  if (!e164) return ALUNO_NAO_SEI;
  const alvo = chaveTelefone(e164);
  const dela = vendas.filter((v) => v.chaves.includes(alvo));
  const desfeitos = new Set(dela.filter((v) => v.desfeita && v.pedido).map((v) => v.pedido));
  const valem = dela.filter((v) => v.paga && !v.desfeita && !(v.pedido && desfeitos.has(v.pedido)));
  if (valem.length === 0) return { situacao: "nao" };
  const venda = valem.reduce((a, b) => ((b.data ?? -Infinity) >= (a.data ?? -Infinity) ? b : a));
  return { situacao: "sim", nome: venda.nome, pedido: venda.pedido };
}
