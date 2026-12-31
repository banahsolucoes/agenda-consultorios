import { parsePhoneNumberFromString } from "libphonenumber-js";
import { clienteSheets, descreverErroGoogle, lerCredencialContaServico } from "@/lib/whatsapp/leadsPlanilhaSheets";
import { DESCRICAO_PRODUTO, formaPagamentoPlanilha } from "@/lib/curso/regras";

// Vendas da InfinitePay na mesma planilha da Appmax ("Vendas Curso Voz
// Exponencial", aba "Vendas", ARCHITECTURE.md §18). Quem preenche o formulário
// entra como "Abandonou o checkout" e vira "Paga" quando o pagamento confirma.
//
// WhatsApp: a coluna é o controle de envio do Apps Script da Appmax, que só
// manda mensagem para linha "Paga" com WhatsApp = "Pendente". Aqui ela NUNCA
// recebe "Pendente": o sistema envia o modelo sozinho e escreve "Enviado ..."
// ou "Erro: ...". Assim o aluno não recebe a mensagem duas vezes.
//
// Colunas achadas pelo título (como faz o script): pode mudar a ordem, não o
// nome. Mesma conta de serviço da leitura (§10.36), mas precisa ser EDITORA da
// planilha. Nunca lança: a planilha é registro, não trava a venda.

export const ESCOPO_ESCRITA = "https://www.googleapis.com/auth/spreadsheets";
const ABA = "Vendas";
const TIMEOUT_MS = 8000;

export const STATUS_PAGA = "Paga";
export const STATUS_NAO_PAGA = "Abandonou o checkout";

export type ColunaVenda =
  | "data"
  | "pedido"
  | "cliente"
  | "telefone"
  | "email"
  | "produto"
  | "pagamento"
  | "parcelas"
  | "total"
  | "status"
  | "whatsapp"
  | "origem";

const TITULOS: Record<ColunaVenda, string[]> = {
  data: ["data"],
  pedido: ["pedido"],
  cliente: ["cliente", "nome"],
  telefone: ["telefone", "celular"],
  email: ["e mail", "email"],
  produto: ["produto"],
  pagamento: ["pagamento", "forma de pagamento"],
  parcelas: ["parcelas"],
  total: ["total"],
  status: ["status"],
  whatsapp: ["whatsapp"],
  origem: ["origem"],
};

export type Valor = string | number;
export type ValoresVenda = Partial<Record<ColunaVenda, Valor>>;

function chave(v: unknown): string {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface Cabecalho {
  linha: number; // 1-based
  colunas: Partial<Record<ColunaVenda, number>>; // índice 0-based
  largura: number;
}

// Cabeçalho nas 5 primeiras linhas: a primeira com "Pedido" e "Status".
export function acharCabecalho(valores: unknown[][]): Cabecalho | null {
  for (let i = 0; i < Math.min(5, valores.length); i++) {
    const nomes = (valores[i] ?? []).map(chave);
    if (!nomes.includes("pedido") || !nomes.includes("status")) continue;
    const colunas: Cabecalho["colunas"] = {};
    for (const [col, titulos] of Object.entries(TITULOS) as [ColunaVenda, string[]][]) {
      const idx = nomes.findIndex((n) => titulos.includes(n));
      if (idx >= 0) colunas[col] = idx;
    }
    return { linha: i + 1, colunas, largura: nomes.length };
  }
  return null;
}

// Linha (1-based) do pedido, ou null.
export function acharLinhaDoPedido(valores: unknown[][], cab: Cabecalho, pedido: string): number | null {
  const col = cab.colunas.pedido;
  if (col === undefined) return null;
  for (let i = cab.linha; i < valores.length; i++) {
    if (String(valores[i]?.[col] ?? "").trim() === pedido) return i + 1;
  }
  return null;
}

export function letraColuna(indice: number): string {
  let n = indice + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function telefonePlanilha(e164: string): string {
  return parsePhoneNumberFromString(`+${e164}`)?.formatInternational() ?? `+${e164}`;
}

// "31/12/2026 14:30" em São Paulo.
export function dataPlanilha(d: Date): string {
  return d
    .toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "America/Sao_Paulo",
    })
    .replace(",", "");
}

export function textoEnviado(d: Date): string {
  return `Enviado ${dataPlanilha(d).replace(/\/\d{4}/, "")}`;
}

export interface AlunoPlanilha {
  pedido: string;
  nome: string;
  email: string;
  telefone: string;
  criadoEm: Date;
  valorCentavos: number;
  origem: string | null;
  status: string;
  formaPagamento: string | null;
  parcelas: number | null;
  valorPagoCentavos: number | null;
}

// Valores da linha. whatsapp: texto da coluna de controle (nunca "Pendente").
export function valoresDaVenda(a: AlunoPlanilha, whatsapp?: string): ValoresVenda {
  const pago = a.status === "PAGO";
  const v: ValoresVenda = {
    data: dataPlanilha(a.criadoEm),
    pedido: a.pedido,
    cliente: a.nome,
    telefone: telefonePlanilha(a.telefone),
    email: a.email,
    produto: DESCRICAO_PRODUTO,
    total: (pago && a.valorPagoCentavos ? a.valorPagoCentavos : a.valorCentavos) / 100,
    status: pago ? STATUS_PAGA : STATUS_NAO_PAGA,
    origem: a.origem ?? "",
  };
  if (pago) {
    v.pagamento = formaPagamentoPlanilha(a.formaPagamento);
    if (a.parcelas) v.parcelas = a.parcelas;
  }
  if (whatsapp !== undefined) v.whatsapp = whatsapp.trim().toLowerCase() === "pendente" ? "Enviado" : whatsapp;
  return v;
}

// Grava com USER_ENTERED (a Data vira data de verdade). Texto que começa com
// = + - @ seria lido como fórmula (o telefone "+55 ..." daria erro): leva um
// apóstrofo na frente, que o Sheets não mostra.
export function protegerTexto(valor: Valor): Valor {
  return typeof valor === "string" && /^[=+\-@]/.test(valor) ? `'${valor}` : valor;
}

type Env = Record<string, string | undefined>;

// Cria ou atualiza a linha do pedido. Na atualização, só mexe nas colunas
// passadas (não apaga "Estornado", "Valor líquido" etc. preenchidos à mão), e
// a Data fica a da primeira gravação.
export async function registrarVendaNaPlanilha(
  aluno: AlunoPlanilha,
  whatsapp?: string,
  env: Env = process.env
): Promise<boolean> {
  const planilhaId = env.PLANILHA_VENDAS_CURSO_ID?.trim();
  if (!planilhaId) {
    console.error("[curso planilha] PLANILHA_VENDAS_CURSO_ID ausente");
    return false;
  }
  const cred = lerCredencialContaServico(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  if (!cred) {
    console.error("[curso planilha] GOOGLE_SERVICE_ACCOUNT_JSON ausente ou inválida");
    return false;
  }
  const opcoes = { timeout: TIMEOUT_MS };
  try {
    const sheets = clienteSheets(cred, ESCOPO_ESCRITA);
    const resp = await sheets.spreadsheets.values.get(
      { spreadsheetId: planilhaId, range: `'${ABA}'!A1:AZ`, valueRenderOption: "UNFORMATTED_VALUE" },
      opcoes
    );
    const valores = (resp.data.values as unknown[][] | undefined) ?? [];
    const cab = acharCabecalho(valores);
    if (!cab) {
      console.error("[curso planilha] aba Vendas sem cabeçalho com Pedido e Status");
      return false;
    }
    const dados = valoresDaVenda(aluno, whatsapp);
    for (const col of Object.keys(dados) as ColunaVenda[]) if (col !== "data") dados[col] = protegerTexto(dados[col]!);
    const linha = acharLinhaDoPedido(valores, cab, aluno.pedido);

    if (linha) {
      delete dados.data;
      const data = (Object.entries(dados) as [ColunaVenda, Valor][]).flatMap(([col, valor]) => {
        const idx = cab.colunas[col];
        return idx === undefined ? [] : [{ range: `'${ABA}'!${letraColuna(idx)}${linha}`, values: [[valor]] }];
      });
      await sheets.spreadsheets.values.batchUpdate(
        { spreadsheetId: planilhaId, requestBody: { valueInputOption: "USER_ENTERED", data } },
        opcoes
      );
      return true;
    }

    const nova: Valor[] = Array(cab.largura).fill("");
    for (const [col, valor] of Object.entries(dados) as [ColunaVenda, Valor][]) {
      const idx = cab.colunas[col];
      if (idx !== undefined) nova[idx] = valor;
    }
    await sheets.spreadsheets.values.append(
      {
        spreadsheetId: planilhaId,
        range: `'${ABA}'!A${cab.linha}`,
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: [nova] },
      },
      opcoes
    );
    return true;
  } catch (erro) {
    console.error("[curso planilha] falha ao gravar a venda:", descreverErroGoogle(erro), { pedido: aluno.pedido });
    return false;
  }
}
