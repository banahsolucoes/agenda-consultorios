import { google, type sheets_v4 } from "googleapis";
import {
  PLANILHA_LEADS_ABA,
  PLANILHA_LEADS_ID,
  chaveTelefone,
  parseLinhasPlanilha,
  validarTelefoneLead,
  type LinhaPlanilhaLead,
} from "@/lib/whatsapp/leadsPlanilha";

// Acesso à planilha de leads por uma conta de serviço do Google (ARCHITECTURE.md
// §10.17), com a planilha compartilhada como Editor só com ela. Não usa o
// OAuth da clínica (que só tem spreadsheets.readonly). Credencial em
// GOOGLE_SERVICE_ACCOUNT_JSON (o JSON completo da chave).
//
// NUNCA logar a credencial: erros de parse viram uma mensagem fixa (o
// JSON.parse do V8 inclui um trecho da entrada na mensagem de erro), e erros
// da API são logados só com código e mensagem (o objeto de erro do gaxios
// carrega os headers da requisição, com o access token).

export const ESCOPO_PLANILHA_LEADS = "https://www.googleapis.com/auth/spreadsheets";

const ABA = `'${PLANILHA_LEADS_ABA}'`;

export interface CredencialContaServico {
  email: string;
  chavePrivada: string; // nunca logar
}

// Aceita o conteúdo do arquivo da chave como está (JSON em várias linhas, como
// foi salvo na Vercel) ou numa linha só: é JSON.parse direto, as quebras de
// linha entre os campos são espaço em branco válido. Tolera BOM no início.
export function lerCredencialContaServico(valor: string | undefined): CredencialContaServico | null {
  const texto = (valor ?? "").replace(/^\uFEFF/, "").trim();
  if (!texto) return null;
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    return null;
  }
  const j = json as { client_email?: unknown; private_key?: unknown };
  if (typeof j?.client_email !== "string" || typeof j?.private_key !== "string") return null;
  // No arquivo, a chave vem com "\n" escapado e o JSON.parse já vira quebra
  // de linha. Se a env tiver sido colada com escape duplo, sobra "\\n"
  // literal: troca por quebra de linha também. "\r\n" vira "\n".
  const chavePrivada = j.private_key.replace(/\\r\\n|\\n/g, "\n").replace(/\r\n/g, "\n");
  return { email: j.client_email, chavePrivada };
}

export function descreverErroGoogle(erro: unknown): string {
  const e = erro as { code?: unknown; response?: { status?: unknown }; message?: unknown };
  const codigo = e?.response?.status ?? e?.code ?? "?";
  const mensagem = typeof e?.message === "string" ? e.message : "erro desconhecido";
  return `code=${String(codigo)} message=${mensagem}`;
}

export function clienteSheets(cred: CredencialContaServico, escopo = ESCOPO_PLANILHA_LEADS): sheets_v4.Sheets {
  const auth = new google.auth.JWT({ email: cred.email, key: cred.chavePrivada, scopes: [escopo] });
  return google.sheets({ version: "v4", auth });
}

export async function lerLinhasLeads(cred: CredencialContaServico): Promise<LinhaPlanilhaLead[]> {
  const resp = await clienteSheets(cred).spreadsheets.values.get({
    spreadsheetId: PLANILHA_LEADS_ID,
    range: `${ABA}!A2:H`,
    // Sem formatação: telefone numérico não vira "5,51E+12".
    valueRenderOption: "UNFORMATTED_VALUE",
  });
  return parseLinhasPlanilha((resp.data.values as unknown[][] | undefined) ?? []);
}

async function lerColunaH(sheets: sheets_v4.Sheets): Promise<string[]> {
  const resp = await sheets.spreadsheets.values.get({
    spreadsheetId: PLANILHA_LEADS_ID,
    range: `${ABA}!H2:H`,
    valueRenderOption: "UNFORMATTED_VALUE",
  });
  return ((resp.data.values as unknown[][] | undefined) ?? []).map((r) => (r?.[0] == null ? "" : String(r[0])));
}

// Escreve os textos na coluna H numa única requisição, só nas linhas em que a
// coluna ainda está vazia (relida logo antes): não sobrescreve um status de
// entrega ("SEM WHATSAPP"/"FALHA NO ENVIO") que o webhook tenha escrito
// durante a execução, nem uma edição manual. Devolve quantas linhas escreveu.
export async function escreverColunaHSeVazia(
  cred: CredencialContaServico,
  marcacoes: { linha: number; texto: string }[]
): Promise<number> {
  if (marcacoes.length === 0) return 0;
  const sheets = clienteSheets(cred);
  const colunaH = await lerColunaH(sheets);
  const livres = marcacoes.filter((m) => !(colunaH[m.linha - 2] ?? "").trim());
  if (livres.length === 0) return 0;
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: PLANILHA_LEADS_ID,
    requestBody: {
      valueInputOption: "RAW",
      data: livres.map((m) => ({ range: `${ABA}!H${m.linha}`, values: [[m.texto]] })),
    },
  });
  return livres.length;
}

// Status de entrega (webhook): escreve na linha guardada na conversa, desde
// que o telefone dela ainda seja o mesmo. Se as linhas mudaram de lugar
// (inserção/remoção na planilha), procura a linha com esse telefone marcada
// "ok". Devolve a linha escrita, ou null se não achou.
export async function escreverStatusEntrega(
  cred: CredencialContaServico,
  linhaGuardada: number,
  telefone: string,
  texto: string
): Promise<number | null> {
  const alvo = chaveTelefone(telefone);
  const linhas = await lerLinhasLeads(cred);
  const mesmaPessoa = (l: LinhaPlanilhaLead) => {
    const tel = validarTelefoneLead(l.telefone);
    return tel !== null && chaveTelefone(tel) === alvo;
  };
  const linha =
    linhas.find((l) => l.linha === linhaGuardada && mesmaPessoa(l)) ??
    linhas.find((l) => l.contato.trim().toLowerCase() === "ok" && mesmaPessoa(l));
  if (!linha) return null;
  await clienteSheets(cred).spreadsheets.values.update({
    spreadsheetId: PLANILHA_LEADS_ID,
    range: `${ABA}!H${linha.linha}`,
    valueInputOption: "RAW",
    requestBody: { values: [[texto]] },
  });
  return linha.linha;
}
