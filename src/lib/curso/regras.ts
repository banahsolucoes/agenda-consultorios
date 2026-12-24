import { componentesSP } from "@/lib/timezone";
import { validarTelefoneCadastro } from "@/lib/whatsapp/telefone";

// Curso Voz Exponencial (ARCHITECTURE.md §18): regras puras, sem Prisma nem
// rede, testáveis em regras.test.ts.

export const TOTAL_AULAS = 12;
export const DIAS_ENTRE_AULAS = 7;

// Modelos aprovados na WABA do consultório.
// liberacao_usuario_cursovozexp: boas-vindas, sem variáveis.
// aula_voz_exp_aviso: {{1}} primeiro nome, {{2}} número da aula, {{3}} link.
export const MODELO_BOAS_VINDAS = "liberacao_usuario_cursovozexp";
export const MODELO_AULA = "aula_voz_exp_aviso";

export const LINK_AREA_MEMBROS_PADRAO = "https://members.kiwify.com/?club=87128f72-3c1c-464d-9282-cb2b297a38e4";
export const INFINITEPAY_HANDLE_PADRAO = "prservicosdigitais";
export const PRECO_CENTAVOS_PADRAO = 19700;
export const DESCRICAO_PRODUTO = "Curso Voz Exponencial";
export const ORIGENS_PADRAO = ["https://pamelarachid.com.br", "https://www.pamelarachid.com.br"];

type Env = Record<string, string | undefined>;

export interface ConfigCurso {
  handle: string;
  precoCentavos: number;
  linkAreaMembros: string;
  urlObrigado: string | null;
  origensPermitidas: string[];
}

export function configCurso(env: Env = process.env): ConfigCurso {
  const preco = Number(env.CURSO_PRECO_CENTAVOS);
  return {
    handle: env.INFINITEPAY_HANDLE?.trim() || INFINITEPAY_HANDLE_PADRAO,
    precoCentavos: Number.isInteger(preco) && preco >= 100 ? preco : PRECO_CENTAVOS_PADRAO,
    linkAreaMembros: env.CURSO_LINK_AREA_MEMBROS?.trim() || LINK_AREA_MEMBROS_PADRAO,
    urlObrigado: env.CURSO_URL_OBRIGADO?.trim() || null,
    origensPermitidas: env.CURSO_ORIGENS_PERMITIDAS
      ? env.CURSO_ORIGENS_PERMITIDAS.split(",").map((o) => o.trim()).filter(Boolean)
      : ORIGENS_PADRAO,
  };
}

// Trava geral: só "false" desliga (formulário, boas-vindas e aulas).
export function cursoAtivo(env: Env = process.env): boolean {
  return env.CURSO_VOZ_EXP_ATIVO !== "false";
}

export type DadosCompra = { nome: string; email: string; telefone: string };

// Valida o que veio do formulário do site. Telefone vira E.164 sem "+".
export function validarDadosCompra(
  bruto: unknown
): { ok: true; dados: DadosCompra } | { ok: false; erro: string } {
  const b = (bruto ?? {}) as Record<string, unknown>;
  const nome = String(b.nome ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 200);
  const whatsapp = String(b.whatsapp ?? b.telefone ?? "").trim();
  if (nome.length < 2) return { ok: false, erro: "Informe seu nome." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, erro: "Informe um e-mail válido." };
  if (!whatsapp) return { ok: false, erro: "Informe seu WhatsApp com DDD." };
  const tel = validarTelefoneCadastro(whatsapp);
  if (!tel.ok || !tel.e164) return { ok: false, erro: "WhatsApp inválido. Use DDD + número, ex.: 11 99999-9999." };
  return { ok: true, dados: { nome, email, telefone: tel.e164 } };
}

export function primeiroNome(nome: string): string {
  const primeiro = nome.trim().split(/\s+/)[0] ?? "";
  if (!primeiro) return "tudo bem";
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

// URL do checkout na resposta de POST /links. A documentação não nomeia o
// campo, então aceita os nomes prováveis.
export function extrairUrlCheckout(resposta: unknown): string | null {
  const r = (resposta ?? {}) as Record<string, unknown>;
  for (const chave of ["url", "link", "checkout_url", "payment_url"]) {
    const v = r[chave];
    if (typeof v === "string" && /^https:\/\//.test(v)) return v;
  }
  const aninhado = r.data;
  if (aninhado && typeof aninhado === "object" && aninhado !== r) return extrairUrlCheckout(aninhado);
  return null;
}

// Dias de calendário em São Paulo entre o pagamento e agora.
export function diasDesdeSP(inicio: Date, agora: Date): number {
  const a = componentesSP(inicio);
  const b = componentesSP(agora);
  return Math.round((Date.UTC(b.ano, b.mes - 1, b.dia) - Date.UTC(a.ano, a.mes - 1, a.dia)) / 86_400_000);
}

// Aula que já deveria ter sido avisada: 1 no dia da compra, 2 no 7º dia,
// 3 no 14º ... até TOTAL_AULAS.
export function aulaDevida(pagoEm: Date, agora: Date): number {
  const dias = Math.max(0, diasDesdeSP(pagoEm, agora));
  return Math.min(TOTAL_AULAS, 1 + Math.floor(dias / DIAS_ENTRE_AULAS));
}

// Próxima aula a avisar hoje, ou null. Uma por dia no máximo: se o cron
// ficou parado, as atrasadas saem uma por execução.
export function proximaAulaParaAvisar(
  aluno: { pagoEm: Date | null; ultimaAulaAvisada: number; status: string },
  agora: Date
): number | null {
  if (aluno.status !== "PAGO" || !aluno.pagoEm) return null;
  if (aluno.ultimaAulaAvisada < 1) return null; // boas-vindas ainda não saiu
  const proxima = aluno.ultimaAulaAvisada + 1;
  if (proxima > TOTAL_AULAS) return null;
  return proxima <= aulaDevida(aluno.pagoEm, agora) ? proxima : null;
}

export function parametrosAula(nome: string, aula: number, link: string): string[] {
  return [primeiroNome(nome), String(aula), link];
}

export function novoPedido(aleatorio: string): string {
  return `VE-${aleatorio}`;
}

// Cabeçalhos CORS do formulário: só as origens do site.
export function cabecalhosCors(origem: string | null, permitidas: string[]): Record<string, string> {
  if (!origem || !permitidas.includes(origem)) return {};
  return {
    "Access-Control-Allow-Origin": origem,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}
