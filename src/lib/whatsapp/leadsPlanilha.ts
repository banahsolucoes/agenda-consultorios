import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { ehNumeroTesteLead } from "@/lib/whatsapp/canal";
import { analisarTelefone } from "@/lib/whatsapp/telefone";

// Primeira mensagem para leads da planilha do ManyChat (ARCHITECTURE.md
// §10.17). Arquivo sem Prisma e sem Google de propósito: só regras puras,
// testadas em leadsPlanilha.test.ts. Leitura/escrita da planilha fica em
// leadsPlanilhaSheets.ts; banco + envio em leadsPlanilhaEnvio.ts.

export const PLANILHA_LEADS_ID = "1eJTW7gSQ_OVlKt4ncf1ZyUw7dj9gruELsB6pQwP4sZQ";
export const PLANILHA_LEADS_ABA = "Página1";

export const TEMPLATE_PRIMEIRO_CONTATO_LEAD = "primeiro_contato_lead";
// Sem botões: termina perguntando as queixas/objetivos (a IA trata a primeira
// resposta escrita como essa resposta, §10.30). Mesmas variáveis. Só com
// WHATSAPP_PRIMEIRO_CONTATO_LEAD_V2_ATIVO = "true" (ausente = modelo atual).
export const TEMPLATE_PRIMEIRO_CONTATO_LEAD_V2 = "primeiro_contato_lead_v2";

export function modeloPrimeiroContatoLeadV2Ativo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_PRIMEIRO_CONTATO_LEAD_V2_ATIVO === "true";
}
// MensagemWhatsapp.tipo do modelo enviado. Não conta como "humano recente"
// para a trava da IA do modo LEAD (§10.15).
export const TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD = "primeiro_contato_lead";
// ConversaWhatsapp.leadOrigem de quem recebeu o modelo.
// Também é a origem passada à IA (montarContexto) e citada no prompt.
export const ORIGEM_LEAD_PLANILHA = "planilha" as const;

export const MAX_ENVIOS_POR_EXECUCAO = 50;
export const CTA_PADRAO = "voz e comunicação";

// Textos da coluna H ("Contato Realizado").
export const STATUS_OK = "ok";
export const STATUS_INVALIDO = "NÚMERO INVÁLIDO";
export const STATUS_DUPLICADO = "DUPLICADO";
export const STATUS_SEM_WHATSAPP = "SEM WHATSAPP";
export const STATUS_FALHA_ENVIO = "FALHA NO ENVIO";
// Modelo de Marketing (primeiro_contato_lead) não é entregue a números dos EUA
// (pausa da Meta para +1, erro 131049). Não envia e não reenvia (§10.21).
export const STATUS_MARKETING_EUA = "MARKETING INDISPONÍVEL EUA";

// Erro da Meta para destinatário sem WhatsApp ("Message undeliverable").
export const ERRO_META_SEM_WHATSAPP = 131026;
// Erro da Meta para Marketing não entregue ("healthy ecosystem engagement"),
// que inclui a pausa de Marketing para números dos EUA.
export const ERRO_META_MARKETING_NAO_ENTREGUE = 131049;

export function ehNumeroEua(e164: string): boolean {
  return parsePhoneNumberFromString(`+${e164.replace(/\D/g, "")}`)?.country === "US";
}

// Travas por env. ATIVO: só "true" liga (ausente = desligado). SOMENTE_TESTE:
// só "false" libera para todos (ausente = só números de teste).
export function flagsLeadsPlanilha(env: Record<string, string | undefined>): {
  ativo: boolean;
  somenteTeste: boolean;
} {
  return {
    ativo: env.WHATSAPP_LEADS_PLANILHA_ATIVO === "true",
    somenteTeste: env.WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE !== "false",
  };
}

// Telefone da planilha → E.164 só com dígitos (sem "+"), ou null se inválido.
// Mesmas regras do resto do sistema (analisarTelefone, §10.21): com "+" mantém
// o país; sem código e com 10–11 dígitos é Brasil, ou o país do código se não
// for número brasileiro válido (ex.: 14073081482, EUA). Só aceita celular
// (FIXED_LINE_OR_MOBILE conta como celular: é o tipo de países como EUA, onde
// fixo e celular não se distinguem).
export function validarTelefoneLead(bruto: unknown): string | null {
  if (bruto === null || bruto === undefined) return null;
  const analisado = analisarTelefone(String(bruto));
  if (!analisado?.valido) return null;
  const tipo = parsePhoneNumberFromString(`+${analisado.e164}`)?.getType();
  return tipo === "MOBILE" || tipo === "FIXED_LINE_OR_MOBILE" ? analisado.e164 : null;
}

// Chave de comparação para duplicados: celular BR com nono dígito
// (55 + DDD + 9 + 8 dígitos) também casa com a forma sem o 9, que é como a
// Meta às vezes devolve o wa_id de contas antigas.
export function chaveTelefone(e164: string): string {
  if (e164.length === 13 && e164.startsWith("55") && e164[4] === "9") return e164.slice(0, 4) + e164.slice(5);
  return e164;
}

function capitalizar(palavra: string): string {
  if (!palavra) return "";
  return palavra[0].toLocaleUpperCase("pt-BR") + palavra.slice(1).toLocaleLowerCase("pt-BR");
}

// {{1}}: primeiro nome capitalizado; sem nome, "@" + Username; sem os dois, null.
export function nomeParaModelo(nome: string, username: string): string | null {
  const primeiro = nome.trim().split(/\s+/)[0] ?? "";
  if (primeiro) return capitalizar(primeiro);
  const usuario = username.trim().replace(/^@+/, "");
  return usuario ? `@${usuario}` : null;
}

// {{2}}: Origem_Cta; vazio, "voz e comunicação".
export function ctaParaModelo(cta: string): string {
  return cta.trim() || CTA_PADRAO;
}

export interface LinhaPlanilhaLead {
  linha: number; // número da linha na planilha (1 = cabeçalho)
  nome: string;
  username: string;
  telefone: string;
  origemCta: string;
  contato: string; // coluna H
}

// Valores de A2:H → linhas. Colunas: nome | Username | telefone | Link |
// Data | Seguidores | Origem_Cta | Contato Realizado.
export function parseLinhasPlanilha(valores: unknown[][]): LinhaPlanilhaLead[] {
  const celula = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  return valores.map((r, i) => ({
    linha: i + 2,
    nome: celula(r[0]),
    username: celula(r[1]),
    telefone: celula(r[2]),
    origemCta: celula(r[6]),
    contato: celula(r[7]),
  }));
}

// Coluna H preenchida com algo que não seja NÚMERO INVÁLIDO/DUPLICADO = o
// telefone já foi contatado (ok, SEM WHATSAPP, FALHA NO ENVIO ou marca manual).
function contaComoContatado(contato: string): boolean {
  const v = contato.trim().toUpperCase();
  return v !== "" && v !== STATUS_INVALIDO && v !== STATUS_DUPLICADO;
}

export interface EnvioPlanejado {
  linha: number;
  telefone: string; // E.164 só dígitos
  nome: string;
  cta: string;
}

export type MotivoPuladoLead = "somente_teste" | "sem_nome" | "limite_execucao";

export interface PlanoLeads {
  envios: EnvioPlanejado[];
  marcacoes: { linha: number; texto: string }[];
  pulados: { linha: number; motivo: MotivoPuladoLead }[];
}

// Decide o que fazer com cada linha pendente (coluna H vazia), na ordem da
// planilha. `enviadosNoBanco`: chave do telefone → linha, das conversas que já
// receberam o modelo (cobre envio feito numa execução que caiu antes de
// escrever "ok"). Linhas puladas ficam intocadas na planilha.
export function planejarLeads(params: {
  linhas: LinhaPlanilhaLead[];
  enviadosNoBanco: Map<string, number>;
  somenteTeste: boolean;
  numerosTeste: Set<string>;
  maxEnvios?: number;
}): PlanoLeads {
  const { linhas, enviadosNoBanco, somenteTeste, numerosTeste } = params;
  const maxEnvios = params.maxEnvios ?? MAX_ENVIOS_POR_EXECUCAO;
  const plano: PlanoLeads = { envios: [], marcacoes: [], pulados: [] };

  const contatados = new Set<string>(enviadosNoBanco.keys());
  for (const l of linhas) {
    if (!contaComoContatado(l.contato)) continue;
    const tel = validarTelefoneLead(l.telefone);
    if (tel) contatados.add(chaveTelefone(tel));
  }

  const vistos = new Set<string>();
  for (const l of linhas) {
    if (l.contato.trim() !== "") continue;
    const tel = validarTelefoneLead(l.telefone);

    // Somente teste: só linhas de números de teste são tocadas.
    if (somenteTeste && (!tel || !ehNumeroTesteLead(tel, numerosTeste))) {
      plano.pulados.push({ linha: l.linha, motivo: "somente_teste" });
      continue;
    }
    if (!tel) {
      plano.marcacoes.push({ linha: l.linha, texto: STATUS_INVALIDO });
      continue;
    }

    const chave = chaveTelefone(tel);
    if (enviadosNoBanco.get(chave) === l.linha) {
      // Enviado numa execução anterior que não chegou a escrever na planilha.
      plano.marcacoes.push({ linha: l.linha, texto: STATUS_OK });
      vistos.add(chave);
      continue;
    }
    if (contatados.has(chave) || vistos.has(chave)) {
      plano.marcacoes.push({ linha: l.linha, texto: STATUS_DUPLICADO });
      continue;
    }

    if (ehNumeroEua(tel)) {
      // O modelo é de Marketing: a Meta não entrega para os EUA.
      plano.marcacoes.push({ linha: l.linha, texto: STATUS_MARKETING_EUA });
      vistos.add(chave);
      continue;
    }

    const nome = nomeParaModelo(l.nome, l.username);
    if (!nome) {
      plano.pulados.push({ linha: l.linha, motivo: "sem_nome" });
      continue;
    }
    vistos.add(chave);
    if (plano.envios.length >= maxEnvios) {
      plano.pulados.push({ linha: l.linha, motivo: "limite_execucao" });
      continue;
    }
    plano.envios.push({ linha: l.linha, telefone: tel, nome, cta: ctaParaModelo(l.origemCta) });
  }
  return plano;
}

// Status do webhook da Meta → texto da coluna H. Só "failed" muda a planilha.
export function textoColunaParaStatus(status: {
  status?: string;
  recipient_id?: string;
  errors?: { code?: number | string }[];
}): string | null {
  if (status.status !== "failed") return null;
  const codigos = (status.errors ?? []).map((e) => Number(e.code));
  if (codigos.includes(ERRO_META_SEM_WHATSAPP)) return STATUS_SEM_WHATSAPP;
  if (codigos.includes(ERRO_META_MARKETING_NAO_ENTREGUE) && status.recipient_id && ehNumeroEua(status.recipient_id)) {
    return STATUS_MARKETING_EUA;
  }
  return STATUS_FALHA_ENVIO;
}

// Corpo do modelo aprovado primeiro_contato_lead ({{1}} = nome, {{2}} = CTA).
// Precisa continuar idêntico ao aprovado na Meta.
const TEXTO_PRIMEIRO_CONTATO_LEAD =
  "Olá, {{1}}! ☀️☀️\nTudo bem com você?\n\nVocê deixou seu contato no Instagram da Fonoaudióloga Pâmela Rachid, pelo post que falava sobre *{{2}}*.\n\nMe chamo Daiane, sou assistente da Dra. Pâmela Rachid. Estamos aqui para te ajudar com o que precisar!\n\nQuer saber como podemos te ajudar com a sua voz?";

// Pergunta final do primeiro_contato_lead_v2. Também é o que identifica, no
// histórico, que a conversa começou pelo _v2 (modeloPrimeiroContatoRecebido).
export const PERGUNTA_PRIMEIRO_CONTATO_LEAD_V2 = "Me conta: quais são hoje as suas queixas ou objetivos com a sua voz?";

// Corpo do modelo aprovado primeiro_contato_lead_v2 ({{1}} = primeiro nome,
// {{2}} = tema do post). Precisa continuar idêntico ao aprovado na Meta.
const TEXTO_PRIMEIRO_CONTATO_LEAD_V2 =
  "Olá, {{1}}! Tudo bem? 😊\n\nAqui é a Daiane, sou assistente da Fono Pâmela Rachid.\n\nVi que você deixou seu contato no post do Instagram dela sobre *{{2}}*.\n\n" +
  `${PERGUNTA_PRIMEIRO_CONTATO_LEAD_V2} Assim consigo te direcionar da melhor forma.`;

// Texto gravado no histórico: o corpo real do modelo com as variáveis
// preenchidas (a IA vê esta fala como da clínica).
export function textoHistoricoPrimeiroContato(nome: string, cta: string, v2 = false): string {
  const corpo = v2 ? TEXTO_PRIMEIRO_CONTATO_LEAD_V2 : TEXTO_PRIMEIRO_CONTATO_LEAD;
  return corpo.replace("{{1}}", () => nome).replace("{{2}}", () => cta);
}

// Qual modelo da planilha a conversa recebeu, pelo texto gravado no histórico
// (a variável pode ter mudado depois do envio). null = nenhum no histórico.
export function modeloPrimeiroContatoRecebido(
  historico: { direcao: string; tipo?: string | null; texto: string }[]
): "v1" | "v2" | null {
  const modelo = historico.find((m) => m.direcao === "saida" && m.tipo === TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD);
  if (!modelo) return null;
  return modelo.texto.includes(PERGUNTA_PRIMEIRO_CONTATO_LEAD_V2) ? "v2" : "v1";
}
