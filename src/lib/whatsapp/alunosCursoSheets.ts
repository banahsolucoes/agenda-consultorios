import { ALUNO_NAO_SEI, lerVendas, procurarAluno, type AlunoDoCurso, type VendaCurso } from "@/lib/whatsapp/alunosCurso";
import {
  clienteSheets,
  descreverErroGoogle,
  lerCredencialContaServico,
  type CredencialContaServico,
} from "@/lib/whatsapp/leadsPlanilhaSheets";

// Leitura da planilha "Vendas Curso Voz Exponencial" (ARCHITECTURE.md §10.36),
// com a conta de serviço dos leads (§10.17) e escopo só de leitura. Nunca lança
// e nunca segura a resposta: variável ausente, erro ou demora = "não sei".
// Nunca logar telefone, nome ou pedido.

export const ESCOPO_SOMENTE_LEITURA = "https://www.googleapis.com/auth/spreadsheets.readonly";
export const CACHE_VENDAS_MS = 5 * 60 * 1000;
export const TIMEOUT_VENDAS_MS = 3000;

let cache: { planilhaId: string; lidoEm: number; vendas: VendaCurso[] | null } | null = null;

export function limparCacheVendasCurso(): void {
  cache = null;
}

// Vendas da aba "Vendas" ou, sem ela, da primeira aba visível que tem coluna de
// telefone; null se nenhuma tem.
async function lerPlanilha(cred: CredencialContaServico, spreadsheetId: string): Promise<VendaCurso[] | null> {
  const sheets = clienteSheets(cred, ESCOPO_SOMENTE_LEITURA);
  const opcoes = { timeout: TIMEOUT_VENDAS_MS };
  const meta = await sheets.spreadsheets.get({ spreadsheetId, fields: "sheets.properties(title,hidden)" }, opcoes);
  const abas = (meta.data.sheets ?? []).flatMap((s) =>
    s.properties?.title && !s.properties.hidden ? [`'${s.properties.title.replace(/'/g, "''")}'`] : []
  );
  if (abas.length === 0) return null;
  const ehVendas = (aba: string) => Number(aba.toLowerCase() === "'vendas'");
  abas.sort((a, b) => ehVendas(b) - ehVendas(a));
  const resp = await sheets.spreadsheets.values.batchGet(
    { spreadsheetId, ranges: abas, valueRenderOption: "UNFORMATTED_VALUE" },
    opcoes
  );
  for (const aba of resp.data.valueRanges ?? []) {
    const vendas = lerVendas((aba.values as unknown[][] | undefined) ?? []);
    if (vendas) return vendas;
  }
  return null;
}

async function carregarVendas(cred: CredencialContaServico, planilhaId: string): Promise<VendaCurso[] | null> {
  if (cache && cache.planilhaId === planilhaId && Date.now() - cache.lidoEm < CACHE_VENDAS_MS) return cache.vendas;
  const vendas = await lerPlanilha(cred, planilhaId);
  if (!vendas) console.error("[curso] planilha de vendas sem coluna de telefone reconhecível");
  cache = { planilhaId, lidoEm: Date.now(), vendas };
  return vendas;
}

export async function consultarAlunoDoCurso(
  telefone: string,
  env: Record<string, string | undefined> = process.env
): Promise<AlunoDoCurso> {
  const planilhaId = env.PLANILHA_VENDAS_CURSO_ID?.trim();
  if (!planilhaId) return ALUNO_NAO_SEI;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  try {
    const cred = lerCredencialContaServico(env.GOOGLE_SERVICE_ACCOUNT_JSON);
    if (!cred) {
      console.error("[curso] GOOGLE_SERVICE_ACCOUNT_JSON ausente ou inválida");
      return ALUNO_NAO_SEI;
    }
    // O limite vale para tudo (token + duas leituras), não para cada chamada.
    const limite = new Promise<never>((_, recusar) => {
      relogio = setTimeout(() => recusar(new Error("tempo esgotado")), TIMEOUT_VENDAS_MS);
    });
    const vendas = await Promise.race([carregarVendas(cred, planilhaId), limite]);
    return vendas ? procurarAluno(vendas, telefone) : ALUNO_NAO_SEI;
  } catch (erro) {
    console.error("[curso] falha ao consultar a planilha de vendas:", descreverErroGoogle(erro));
    return ALUNO_NAO_SEI;
  } finally {
    clearTimeout(relogio);
  }
}
