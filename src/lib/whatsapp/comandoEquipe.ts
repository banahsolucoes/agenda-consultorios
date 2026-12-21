import { chaveTelefoneFunil } from "@/lib/funil";
import { primeiroNome } from "@/lib/templatesMensagem";
import { formatarHoraConfirmacaoDia } from "@/lib/whatsapp/confirmacaoDia";
import { codigoReuniaoMeet } from "@/lib/whatsapp/lembrete30min";

// Comandos da equipe pelo WhatsApp do consultório (ARCHITECTURE.md §10.23).
// Regras puras, sem Prisma nem rede, testadas em comandoEquipe.test.ts. A IA
// só interpreta o pedido (ação + nome ou número da opção); quem escolhe a
// sessão é o código, e só com uma escolha única. A orquestração fica em
// src/lib/ia/comandoEquipe.ts.

type Env = Record<string, string | undefined>;

// ConversaWhatsapp.modo da conversa de um número da equipe no canal do
// consultório: fora do modo LEAD (Funil, IA do lead) e do modo paciente.
export const MODO_EQUIPE = "EQUIPE";
// ConversaWhatsapp.estado enquanto a pergunta "qual paciente?" espera resposta.
export const ESTADO_COMANDO_PENDENTE = "comando_pendente";
// MensagemWhatsapp.tipo: o aviso enviado à paciente e as respostas à equipe.
export const TIPO_MENSAGEM_AVISO_SALA = "aviso_sala";
export const TIPO_MENSAGEM_COMANDO_EQUIPE = "comando_equipe";
// LogAuditoria.acao
export const LOG_AVISO_SALA = "WHATSAPP_AVISO_SALA";
export const LOG_COMANDO_PERGUNTA = "WHATSAPP_COMANDO_PERGUNTA";
export const LOG_COMANDO_NAO_ENTENDIDO = "WHATSAPP_COMANDO_NAO_ENTENDIDO";
// Aviso de atraso (§10.32): "avise a Paula que estou atrasada 10 minutos".
export const TIPO_MENSAGEM_AVISO_ATRASO = "aviso_atraso";
export const LOG_AVISO_ATRASO = "WHATSAPP_AVISO_ATRASO";
// Modelo de Utilidade para a janela fechada: {{1}} primeiro nome, {{2}} tempo
// ("10 minutos"), {{3}} novo horário (início da sessão + atraso, "10h15").
export const TEMPLATE_AVISO_ATRASO = "aviso_atraso";

// Modelos de Utilidade, só com botão do Meet (não há variante sem link). O
// original tem "Dra. Pâmela" fixo no corpo: só serve para pedido da Pâmela
// (WHATSAPP_NUMERO_PAMELA). O _v3 (aprovado em 2026-12; o _v2 nunca existiu
// na Meta) diz só "Dra." e serve para qualquer profissional; liga com
// WHATSAPP_AVISO_SALA_V2_ATIVO (nome da variável mantido).
export const TEMPLATE_AVISO_SALA = "aviso_dra_na_sala"; // botão URL https://meet.google.com/{{1}}
export const TEMPLATE_AVISO_SALA_V3 = "aviso_dra_na_sala_v3"; // botão URL https://meet.google.com/{{1}}
// Resposta a quem pediu quando o modelo com o nome da Pâmela não pode ser usado.
export const TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL =
  "Não consegui avisar a paciente: a conversa dela no WhatsApp está fechada. Avise por ligação.";
// Sessão presencial não tem aviso de sala (nem texto livre nem modelo).
export const TEXTO_PRESENCIAL_SEM_AVISO_SALA = "Sessão presencial não precisa de aviso de sala. Não enviei nada.";
// Online sem link do Meet no padrão, com a janela fechada: não há modelo sem botão.
export function textoAvisoSalaSemLinkJanelaFechada(nome: string): string {
  return `Não consegui avisar ${nome}: a conversa está fechada e a sessão não tem link do Meet no padrão meet.google.com. Avise por ligação.`;
}

// Sessão "da vez" (ver sessoesDaVez): começou há até TOLERANCIA_ATRASO_MIN
// (paciente atrasado), ou começa nos próximos JANELA_PROXIMA_SESSAO_MIN, ou
// ainda está em andamento.
export const TOLERANCIA_ATRASO_MIN = 20;
export const JANELA_PROXIMA_SESSAO_MIN = 15;
export const VALIDADE_PERGUNTA_MS = 30 * 60 * 1000;
export const AVISO_REPETIDO_MS = 10 * 60 * 1000;

// Filtro antes da IA: só texto que fala de sala, entrar, esperar, chamar ou
// avisar pode ser pedido de aviso. O resto ("bom dia", "obrigada", "vou
// almoçar", "e a avaliação de hoje?") é conversa normal: silêncio, sem gastar
// IA. Com pergunta "qual paciente?" pendente o filtro não vale (a resposta
// pode ser só "2" ou "Ana").
const PALAVRAS_PEDIDO_AVISO =
  /\b(salas?|entr(a|ar|ou|e|em|ando|ei)|esper\w*|aguard\w*|cham\w*|avis\w*|cade|atras\w*)\b/;
export function podeSerPedidoDeAviso(texto: string): boolean {
  return PALAVRAS_PEDIDO_AVISO.test(semAcento(texto));
}

// Só mensagem de texto (com conteúdo) pode ser comando da equipe. Áudio,
// imagem, vídeo, documento, figurinha, reação, localização, botão etc. ficam
// só gravados, sem resposta: a equipe também conversa normalmente por esse
// número. Pedido de texto não reconhecido também não recebe resposta.
export function ehTextoComandoEquipe(m: { tipo: string | null; texto: string | null }): boolean {
  return m.tipo === "text" && Boolean(m.texto?.trim());
}

// ---------------------------------------------------------------- números e flags

// WHATSAPP_NUMEROS_EQUIPE: lista por vírgula, ponto e vírgula ou quebra de
// linha; o número pode ter máscara.
function chavesDaLista(valor: string | undefined): string[] {
  const chaves = new Set<string>();
  for (const item of (valor ?? "").split(/[,;\n]+/)) {
    const chave = chaveTelefoneFunil(item.trim());
    if (chave) chaves.add(chave);
  }
  return [...chaves];
}

export function numerosEquipe(env: Env = process.env): string[] {
  return chavesDaLista(env.WHATSAPP_NUMEROS_EQUIPE);
}

// Compara pela chave do Funil, que ignora o 9º dígito do celular BR (o "from"
// da Meta pode vir sem ele).
export function ehNumeroEquipe(telefone: string, env: Env = process.env): boolean {
  const chave = chaveTelefoneFunil(telefone);
  return Boolean(chave) && numerosEquipe(env).includes(chave!);
}

// WHATSAPP_NUMERO_PAMELA: número(s) da Pâmela dentro da equipe (mesmo
// formato). Só o pedido dela pode usar os modelos antigos, que têm o nome
// dela fixo. Vazio = ninguém usa os modelos antigos.
export function ehNumeroPamela(telefone: string, env: Env = process.env): boolean {
  const chave = chaveTelefoneFunil(telefone);
  return Boolean(chave) && chavesDaLista(env.WHATSAPP_NUMERO_PAMELA).includes(chave!);
}

export function avisoSalaModeloAtivo(env: Env = process.env): boolean {
  return env.WHATSAPP_AVISO_SALA_MODELO_ATIVO === "true";
}

export function avisoSalaV2Ativo(env: Env = process.env): boolean {
  return env.WHATSAPP_AVISO_SALA_V2_ATIVO === "true";
}

export function avisoAtrasoModeloAtivo(env: Env = process.env): boolean {
  return env.WHATSAPP_AVISO_ATRASO_MODELO_ATIVO === "true";
}

// ---------------------------------------------------------------- interpretação (saída da IA)

// AVISAR_NA_SALA e ESCOLHER_PACIENTE: aviso de sala. CONSULTAR: pergunta sobre
// agenda/pacientes, respondida só com leitura do banco (consultaEquipe.ts).
// PEDIDO_ACAO: pedido para criar/alterar/confirmar/remarcar/cancelar/enviar
// algo: nunca é feito, vira resposta fixa + aviso à equipe. AVISAR_ATRASO:
// pedido para avisar a paciente que a profissional vai atrasar (§10.32).
// INFORMAR_ATRASO: "estou atrasada 10 min" sem pedir aviso → o sistema
// oferece avisar a próxima paciente.
export type AcaoComando =
  | "AVISAR_NA_SALA"
  | "AVISAR_ATRASO"
  | "INFORMAR_ATRASO"
  | "ESCOLHER_PACIENTE"
  | "CONSULTAR"
  | "PEDIDO_ACAO"
  | "NAO_ENTENDI";
const ACOES: AcaoComando[] = ["AVISAR_NA_SALA", "AVISAR_ATRASO", "INFORMAR_ATRASO", "ESCOLHER_PACIENTE", "CONSULTAR", "PEDIDO_ACAO", "NAO_ENTENDI"];

export type TipoConsulta =
  | "PROXIMA_SESSAO" // "qual o próximo paciente?"
  | "AGENDA_DIA" // "quem eu tenho hoje / amanhã / na quarta?"
  | "SESSAO_PACIENTE" // "que horas é a sessão da Fulana?"
  | "PACOTE_PACIENTE" // "quantas sessões a Fulana ainda tem?", "até quando vale o pacote?"
  | "MODALIDADE_PACIENTE" // "é online ou presencial?", "qual o link da Fulana?"
  | "CONFIRMACAO_PACIENTE"; // "a Fulana confirmou?"
export const TIPOS_CONSULTA: TipoConsulta[] = [
  "PROXIMA_SESSAO",
  "AGENDA_DIA",
  "SESSAO_PACIENTE",
  "PACOTE_PACIENTE",
  "MODALIDADE_PACIENTE",
  "CONFIRMACAO_PACIENTE",
];

export interface InterpretacaoComando {
  acao: AcaoComando;
  paciente: string | null; // nome citado pela equipe, como foi escrito
  opcao: number | null; // número escolhido na lista da pergunta
  // Só para CONSULTAR (ausente = null/false).
  consulta?: TipoConsulta | null;
  data?: string | null; // "YYYY-MM-DD" (AGENDA_DIA)
  incluirCanceladas?: boolean;
  // Só para AVISAR_ATRASO e INFORMAR_ATRASO: minutos de atraso citados (null = não disse; a
  // profissional é perguntada antes de enviar).
  atrasoMin?: number | null;
}

export const INTERPRETACAO_SCHEMA = {
  type: "object",
  properties: {
    acao: { type: "string", enum: ACOES },
    paciente: { anyOf: [{ type: "string" }, { type: "null" }] },
    opcao: { anyOf: [{ type: "integer" }, { type: "null" }] },
    consulta: { anyOf: [{ type: "string", enum: TIPOS_CONSULTA }, { type: "null" }] },
    data: { anyOf: [{ type: "string" }, { type: "null" }] },
    incluirCanceladas: { type: "boolean" },
    atrasoMin: { anyOf: [{ type: "integer" }, { type: "null" }] },
  },
  required: ["acao", "paciente", "opcao", "consulta", "data", "incluirCanceladas", "atrasoMin"],
  additionalProperties: false,
} as const;

// Saída inválida conta como "não entendi" (nunca age no escuro). CONSULTAR
// sem tipo de consulta válido também.
export function normalizarInterpretacao(bruto: unknown): InterpretacaoComando {
  const naoEntendi: InterpretacaoComando = {
    acao: "NAO_ENTENDI",
    paciente: null,
    opcao: null,
    consulta: null,
    data: null,
    incluirCanceladas: false,
    atrasoMin: null,
  };
  let dado: unknown = bruto;
  if (typeof bruto === "string") {
    try {
      dado = JSON.parse(bruto);
    } catch {
      return naoEntendi;
    }
  }
  if (!dado || typeof dado !== "object") return naoEntendi;
  const o = dado as Record<string, unknown>;
  if (!ACOES.includes(o.acao as AcaoComando)) return naoEntendi;
  const acao = o.acao as AcaoComando;
  const paciente = typeof o.paciente === "string" && o.paciente.trim() ? o.paciente.trim() : null;
  const opcao = typeof o.opcao === "number" && Number.isInteger(o.opcao) ? o.opcao : null;
  const consulta = TIPOS_CONSULTA.includes(o.consulta as TipoConsulta) ? (o.consulta as TipoConsulta) : null;
  if (acao === "CONSULTAR" && !consulta) return naoEntendi;
  const data = typeof o.data === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.data.trim()) ? o.data.trim() : null;
  // Atraso fora de 1 min a 3 h é tratado como "não disse" (pergunta o tempo).
  const atrasoMin =
    typeof o.atrasoMin === "number" && Number.isInteger(o.atrasoMin) && o.atrasoMin >= 1 && o.atrasoMin <= 180 ? o.atrasoMin : null;
  return {
    acao,
    paciente,
    opcao,
    consulta: acao === "CONSULTAR" ? consulta : null,
    data: acao === "CONSULTAR" ? data : null,
    incluirCanceladas: acao === "CONSULTAR" && o.incluirCanceladas === true,
    atrasoMin: acao === "AVISAR_ATRASO" || acao === "INFORMAR_ATRASO" ? atrasoMin : null,
  };
}

// ---------------------------------------------------------------- sessões candidatas

export interface SessaoCandidata {
  id: string;
  pacienteId?: string | null;
  inicio: Date;
  duracaoMin: number;
  nome: string;
  telefone: string | null; // já validado (E.164) ou null
  ehOnline: boolean | null;
  linkMeet: string | null;
}

// Começou há até 20 min, começa nos próximos 15 min, ou ainda não terminou.
export function sessoesNaJanela(sessoes: SessaoCandidata[], agora: Date): SessaoCandidata[] {
  return sessoesDaVez(sessoes, agora, "todas");
}

// Sessões "da vez", em duas faixas de prioridade:
//   1. começou há até 20 min (paciente atrasado) ou começa nos próximos 15 min;
//   2. começou há mais de 20 min e ainda não terminou.
// Devolve a primeira faixa que tiver sessão ("todas" = as duas juntas). Assim,
// em sessões coladas (14h–14h45 e 14h45), às 14h40 vale a das 14h45. Duas
// sessões na mesma faixa = dúvida: quem chama pergunta.
export function sessoesDaVez(
  sessoes: SessaoCandidata[],
  agora: Date,
  modo: "prioridade" | "todas" = "prioridade"
): SessaoCandidata[] {
  const t = agora.getTime();
  const limiteAtraso = t - TOLERANCIA_ATRASO_MIN * 60_000;
  const inicio = (s: SessaoCandidata) => s.inicio.getTime();
  const perto = sessoes.filter((s) => inicio(s) >= limiteAtraso && inicio(s) <= t + JANELA_PROXIMA_SESSAO_MIN * 60_000);
  const emAndamento = sessoes.filter((s) => inicio(s) < limiteAtraso && inicio(s) + s.duracaoMin * 60_000 > t);
  if (modo === "todas") return [...perto, ...emAndamento];
  return perto.length > 0 ? perto : emAndamento;
}

// Sessões de hoje que ainda não terminaram (lista da pergunta quando não há
// sessão agora).
export function sessoesRestantesDoDia(sessoes: SessaoCandidata[], agora: Date): SessaoCandidata[] {
  return sessoes.filter((s) => s.inicio.getTime() + s.duracaoMin * 60_000 > agora.getTime());
}

function semAcento(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const PALAVRAS_IGNORADAS = new Set(["a", "o", "da", "de", "do", "das", "dos", "e", "paciente", "sra", "sr", "dona"]);

function palavras(t: string): string[] {
  return semAcento(t)
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length > 0 && !PALAVRAS_IGNORADAS.has(p));
}

// Todas as palavras citadas precisam ser palavras inteiras do nome ("Ana" não
// casa com "Anabela"; "Ana Souza" casa com "Ana Paula Souza").
export function casaNome(citado: string, nomeCompleto: string): boolean {
  const busca = palavras(citado);
  if (busca.length === 0) return false;
  const nome = new Set(palavras(nomeCompleto));
  return busca.every((p) => nome.has(p));
}

// ---------------------------------------------------------------- decisão

export type DecisaoComando =
  | { tipo: "NAO_ENTENDI" }
  | { tipo: "ENVIAR"; sessao: SessaoCandidata }
  // candidatos vazio = nada a escolher (a pergunta não fica pendente)
  | { tipo: "PERGUNTAR"; texto: string; candidatos: SessaoCandidata[] };

function rotulo(s: SessaoCandidata): string {
  return `${s.nome} — ${formatarHoraConfirmacaoDia(s.inicio)}${s.telefone ? "" : " (sem telefone)"}`;
}

export function textoPergunta(motivo: string, candidatos: SessaoCandidata[]): string {
  const comTelefone = candidatos.filter((s) => s.telefone);
  if (comTelefone.length === 0) return `${motivo} Não enviei nada.`;
  return [
    `${motivo} Qual paciente devo avisar?`,
    ...comTelefone.map((s, i) => `${i + 1}) ${rotulo(s)}`),
    "Responda com o número ou o nome.",
  ].join("\n");
}

function perguntar(motivo: string, candidatos: SessaoCandidata[]): DecisaoComando {
  const comTelefone = candidatos.filter((s) => s.telefone);
  return { tipo: "PERGUNTAR", texto: textoPergunta(motivo, comTelefone), candidatos: comTelefone };
}

function unicaComTelefone(lista: SessaoCandidata[], hoje: SessaoCandidata[], agora: Date): DecisaoComando {
  const s = lista[0];
  if (s.telefone) return { tipo: "ENVIAR", sessao: s };
  return perguntar(
    `${s.nome} não tem telefone válido no cadastro.`,
    sessoesRestantesDoDia(hoje, agora).filter((o) => o.id !== s.id)
  );
}

// Decide o que fazer com o pedido. `hoje`: sessões a realizar de hoje (com
// paciente); `pendentes`: candidatos da última pergunta ainda válida, na ordem
// em que foram listados (null = nenhuma pergunta pendente). Envia só quando a
// sessão é única; qualquer dúvida vira pergunta.
export function decidirComando(p: {
  interpretacao: InterpretacaoComando;
  agora: Date;
  hoje: SessaoCandidata[];
  pendentes: SessaoCandidata[] | null;
}): DecisaoComando {
  const { interpretacao: i, agora, hoje, pendentes } = p;

  // CONSULTAR, PEDIDO_ACAO, AVISAR_ATRASO e INFORMAR_ATRASO são tratados antes
  // (src/lib/ia/comandoEquipe.ts; o atraso decide em decidirAvisoAtraso). A
  // resposta a uma pergunta do atraso passa por aqui (ESCOLHER_PACIENTE).
  if (["NAO_ENTENDI", "CONSULTAR", "PEDIDO_ACAO", "AVISAR_ATRASO", "INFORMAR_ATRASO"].includes(i.acao)) {
    return { tipo: "NAO_ENTENDI" };
  }

  if (i.acao === "ESCOLHER_PACIENTE") {
    if (!pendentes || pendentes.length === 0) return { tipo: "NAO_ENTENDI" };
    if (i.opcao !== null) {
      const s = pendentes[i.opcao - 1];
      if (s && !s.id) return perguntar(`A opção ${i.opcao} saiu da agenda.`, pendentes);
      if (s) return unicaComTelefone([s], hoje, agora);
      return perguntar(`Não há opção ${i.opcao}.`, pendentes);
    }
    if (i.paciente) {
      const naLista = pendentes.filter((s) => casaNome(i.paciente!, s.nome));
      if (naLista.length === 1) return unicaComTelefone(naLista, hoje, agora);
      const noDia = sessoesRestantesDoDia(hoje, agora).filter((s) => casaNome(i.paciente!, s.nome));
      if (naLista.length === 0 && noDia.length === 1) return unicaComTelefone(noDia, hoje, agora);
      if (naLista.length > 1 || noDia.length > 1) return perguntar(`Mais de uma paciente com "${i.paciente}".`, naLista.length > 1 ? naLista : noDia);
      return perguntar(`Não encontrei "${i.paciente}" nas sessões de hoje.`, pendentes);
    }
    return perguntar("Não entendi qual paciente.", pendentes);
  }

  // AVISAR_NA_SALA
  const restantes = sessoesRestantesDoDia(hoje, agora);
  if (i.paciente) {
    // Nome citado: procura nas sessões de hoje que ainda não terminaram, com
    // prioridade para a sessão da vez; um só → avisa; mais de um → pergunta.
    const comNome = restantes.filter((s) => casaNome(i.paciente!, s.nome));
    if (comNome.length === 0) {
      const opcoes = sessoesNaJanela(hoje, agora);
      return perguntar(`Não encontrei "${i.paciente}" nas sessões de hoje.`, opcoes.length > 0 ? opcoes : restantes);
    }
    const daVez = sessoesDaVez(comNome, agora);
    const escolhidas = daVez.length > 0 ? daVez : comNome;
    if (escolhidas.length === 1) return unicaComTelefone(escolhidas, hoje, agora);
    return perguntar(`Mais de uma sessão hoje com "${i.paciente}".`, escolhidas);
  }
  const janela = sessoesDaVez(hoje, agora);
  if (janela.length === 1) return unicaComTelefone(janela, hoje, agora);
  if (janela.length > 1) return perguntar("Há mais de uma sessão agora.", janela);
  return perguntar(
    restantes.length > 0
      ? `Não encontrei sessão em andamento nem nos próximos ${JANELA_PROXIMA_SESSAO_MIN} minutos.`
      : "Não há mais sessões hoje.",
    restantes
  );
}

// ---------------------------------------------------------------- envio à paciente

// Sem nome da profissional: o mesmo aviso serve para qualquer uma.
export function textoAvisoSala(nome: string): string {
  return `Olá, ${primeiroNome(nome)}! A Dra. já está na sala te esperando 😊`;
}

// Corpos dos modelos com botão, iguais aos aprovados na Meta (o histórico
// grava o que a paciente vê): aviso_dra_na_sala e aviso_dra_na_sala_v3.
function textoAvisoSalaModeloComLink(nome: string, v3: boolean): string {
  return v3
    ? `${textoAvisoSala(nome)}\n\n👇 Toque no botão abaixo para entrar na sala.`
    : `Olá, ${primeiroNome(nome)}! A Dra. Pâmela já está na sala te esperando 😊.\n\nToque no botão abaixo para entrar na sessão.`;
}

export type PlanoAvisoSala =
  | { via: "livre"; texto: string; semLink: boolean }
  | { via: "modelo"; template: string; parametros: string[]; sufixoBotaoUrl: string; texto: string; semLink: false }
  // respostaEquipe: texto exato para quem pediu (senão, o padrão com o motivo).
  | { via: "nao_enviar"; motivo: string; respostaEquipe?: string };

// Presencial (TipoSessao.ehOnline === false) → nunca avisa: responde que não
// precisa. Janela aberta → texto livre (com o link, se houver), para qualquer
// profissional. Fechada → só modelo com botão do Meet (link no padrão); sem
// link no padrão → não envia e pede ligação:
//   - WHATSAPP_AVISO_SALA_V2_ATIVO=true → aviso_dra_na_sala_v3 (sem nome), para todas;
//   - senão, pedido da Pâmela → aviso_dra_na_sala (com o nome dela), só com
//     WHATSAPP_AVISO_SALA_MODELO_ATIVO=true;
//   - senão (outra profissional) → não envia: o modelo antigo diria
//     "Dra. Pâmela" para a paciente de outra profissional.
// pedidoDaPamela e modeloV2Ativo têm padrão "como antes do v3".
export function planejarAvisoSala(p: {
  sessao: SessaoCandidata;
  janelaAberta: boolean;
  modeloAtivo: boolean;
  modeloV2Ativo?: boolean;
  pedidoDaPamela?: boolean;
}): PlanoAvisoSala {
  const { sessao, janelaAberta, modeloAtivo, modeloV2Ativo = false, pedidoDaPamela = true } = p;
  const base = textoAvisoSala(sessao.nome);
  const link = sessao.ehOnline ? sessao.linkMeet?.trim() || null : null;
  const semLink = Boolean(sessao.ehOnline) && !link;

  if (sessao.ehOnline === false) {
    return { via: "nao_enviar", motivo: "sessão presencial não tem aviso de sala", respostaEquipe: TEXTO_PRESENCIAL_SEM_AVISO_SALA };
  }

  if (janelaAberta) {
    return { via: "livre", texto: link ? `${base}\n\nLink da sessão: ${link}` : base, semLink };
  }

  let modelo: { template: string; corpoComLink: string; botao: string };
  if (modeloV2Ativo) {
    modelo = { template: TEMPLATE_AVISO_SALA_V3, corpoComLink: textoAvisoSalaModeloComLink(sessao.nome, true), botao: "Entrar na sessão" };
  } else if (!pedidoDaPamela) {
    return {
      via: "nao_enviar",
      motivo: `a janela de 24h está fechada, o pedido não é da Pâmela e o modelo ${TEMPLATE_AVISO_SALA_V3} ainda não está ativo`,
      respostaEquipe: TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL,
    };
  } else if (!modeloAtivo) {
    return { via: "nao_enviar", motivo: `a janela de 24h está fechada e o modelo ${TEMPLATE_AVISO_SALA} ainda não está ativo` };
  } else {
    modelo = { template: TEMPLATE_AVISO_SALA, corpoComLink: textoAvisoSalaModeloComLink(sessao.nome, false), botao: "Entrar na Sessão" };
  }

  const codigo = sessao.ehOnline ? codigoReuniaoMeet(link) : null;
  if (!codigo) {
    return {
      via: "nao_enviar",
      motivo: "a janela de 24h está fechada e a sessão não tem link do Meet no padrão (não há modelo sem link)",
      respostaEquipe: textoAvisoSalaSemLinkJanelaFechada(sessao.nome),
    };
  }
  return {
    via: "modelo",
    template: modelo.template,
    parametros: [primeiroNome(sessao.nome)],
    sufixoBotaoUrl: codigo,
    // Corpo do modelo (o que a paciente vê), mais o link do botão.
    texto: `${modelo.corpoComLink}\n[botão ${modelo.botao}: ${link}]`,
    semLink: false,
  };
}

export function textoConfirmacaoEquipe(nome: string, plano: Exclude<PlanoAvisoSala, { via: "nao_enviar" }>): string {
  const obs: string[] = [];
  if (plano.semLink) obs.push("sem o link do Meet: não está cadastrado no padrão meet.google.com");
  if (plano.via === "modelo") obs.push("por modelo, janela de 24h fechada");
  return `Avisei ${nome} ✅${obs.length ? ` (${obs.join("; ")})` : ""}`;
}

// Pergunta pendente: candidatos gravados no log da pergunta, se ainda válida.
export function pendentesDaPergunta(p: {
  estado: string;
  // validadeMs: padrão VALIDADE_PERGUNTA_MS (aviso de sala); o atraso usa
  // VALIDADE_PERGUNTA_ATRASO_MS.
  pergunta: { criadoEm: Date; candidatos: string[]; validadeMs?: number } | null;
  agora: Date;
  hoje: SessaoCandidata[];
}): SessaoCandidata[] | null {
  if (p.estado !== ESTADO_COMANDO_PENDENTE || !p.pergunta) return null;
  if (p.agora.getTime() - p.pergunta.criadoEm.getTime() > (p.pergunta.validadeMs ?? VALIDADE_PERGUNTA_MS)) return null;
  const porId = new Map(p.hoje.map((s) => [s.id, s]));
  // Sessão que saiu da agenda (cancelada, arquivada) some da lista, mas a
  // numeração listada é preservada: opção sem sessão vira "não há opção".
  const lista = p.pergunta.candidatos.map((id) => porId.get(id));
  if (lista.every((s) => !s)) return null;
  return lista.map((s) => s ?? ({ ...SESSAO_REMOVIDA } as SessaoCandidata));
}

const SESSAO_REMOVIDA: SessaoCandidata = {
  id: "",
  inicio: new Date(0),
  duracaoMin: 0,
  nome: "(sessão removida da agenda)",
  telefone: null,
  ehOnline: null,
  linkMeet: null,
};

// ---------------------------------------------------------------- aviso de atraso (§10.32)

// 10 → "10 minutos"; 60 → "1 hora"; 90 → "1 hora e 30 minutos".
export function textoTempoAtraso(minutos: number): string {
  const unidade = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
  if (minutos < 60) return unidade(minutos, "minuto", "minutos");
  const horas = unidade(Math.floor(minutos / 60), "hora", "horas");
  const resto = minutos % 60;
  return resto ? `${horas} e ${unidade(resto, "minuto", "minutos")}` : horas;
}

// Corpo do modelo aviso_atraso ({{1}}, {{2}}, {{3}}); o mesmo texto vai em
// texto livre com a janela aberta.
export function textoAvisoAtraso(nome: string, tempo: string, novoHorario: string): string {
  return `Olá, ${primeiroNome(nome)}! 😊\n\nA Dra. está com cerca de ${tempo} de atraso. A sua sessão vai começar às ${novoHorario}.\n\nObrigada pela compreensão! 💜`;
}

// Novo horário = início da sessão + atraso, em SP ("10h15").
export function novoHorarioAtraso(inicio: Date, atrasoMin: number): string {
  return formatarHoraConfirmacaoDia(new Date(inicio.getTime() + atrasoMin * 60_000));
}

// Pergunta quando o tempo não foi dito: não se calcula o novo horário no escuro.
export function textoPerguntaTempoAtraso(nome: string, profissional: string | null): string {
  return comVocativo(profissional, `quantos minutos de atraso devo dizer para ${primeiroNome(nome)}?`);
}

// Tempo de atraso numa resposta curta ("10", "10 min", "uns 15", "meia
// hora", "1h30", "uma hora e meia", "quinze"). null = não achou (1 a 180).
const NUMEROS_ESCRITOS: Record<string, number> = {
  cinco: 5, dez: 10, quinze: 15, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, uma: 1, um: 1, duas: 2, dois: 2,
};
export function minutosDoTexto(texto: string): number | null {
  const t = semAcento(texto).replace(/\bvinte e cinco\b/g, "25").replace(/\bmeia hora\b/g, "30 min");
  const num = (v: string) => (/^\d+$/.test(v) ? Number(v) : (NUMEROS_ESCRITOS[v] ?? NaN));
  const palavraNum = "(\\d{1,3}|" + Object.keys(NUMEROS_ESCRITOS).join("|") + ")";
  let total: number | null = null;
  const horas = new RegExp(`\\b${palavraNum}\\s*h(?:oras?|rs?)?(?![a-z])(?:\\s*e\\s*(meia|\\d{1,2})|\\s*(\\d{2})\\b)?`).exec(t);
  if (horas) {
    const resto = horas[2] === "meia" ? 30 : Number(horas[2] ?? horas[3] ?? 0);
    total = num(horas[1]) * 60 + resto;
  } else {
    const minutos = new RegExp(`\\b${palavraNum}\\b`).exec(t);
    if (minutos) total = num(minutos[1]);
  }
  return total !== null && Number.isInteger(total) && total >= 1 && total <= 180 ? total : null;
}

export function textoConfirmacaoAtraso(nome: string): string {
  return `Aviso enviado para ${primeiroNome(nome)} ✅`;
}

export function textoAtrasoJanelaFechada(nome: string): string {
  return `A conversa com ${primeiroNome(nome)} está fechada, avise por ligação.`;
}

// Sessão "próxima" para o atraso: em andamento ou começando nas próximas 2 h.
export const JANELA_ATRASO_MIN = 120;
// Pergunta do atraso ("Devo enviar o aviso…?", "qual paciente?") expira em 15 min.
export const VALIDADE_PERGUNTA_ATRASO_MS = 15 * 60 * 1000;
export const TEXTO_ATRASO_NINGUEM_AVISADO = "Ok, não avisei ninguém.";

// Nome de quem pediu, para chamá-la na resposta: WHATSAPP_NUMERO_PAMELA →
// "Pâmela", WHATSAPP_NUMERO_JUBA → "Juba"; outro número → null (sem vocativo).
export function nomeProfissional(telefone: string, env: Env = process.env): string | null {
  if (ehNumeroPamela(telefone, env)) return "Pâmela";
  const chave = chaveTelefoneFunil(telefone);
  if (chave && chavesDaLista(env.WHATSAPP_NUMERO_JUBA).includes(chave)) return "Juba";
  return null;
}

// Frases sem artigo antes do nome (não há gênero no cadastro). O texto vem
// com a 1ª letra minúscula quando não começa por nome: "Pâmela, há mais…";
// sem vocativo, a 1ª letra sobe ("Há mais…").
function comVocativo(profissional: string | null, texto: string): string {
  return profissional ? `${profissional}, ${texto}` : `${texto.charAt(0).toUpperCase()}${texto.slice(1)}`;
}

export type DecisaoAtraso =
  | { tipo: "ENVIAR"; sessao: SessaoCandidata }
  // Resposta à profissional sem nada pendente (sem sessão, sem telefone).
  | { tipo: "RESPONDER"; texto: string }
  // sugestao: "Devo enviar o aviso para…?" (um candidato, sim/não); senão lista.
  // SILENCIO: informe de atraso sem sessão próxima, nenhuma resposta.
  | { tipo: "PERGUNTAR"; texto: string; candidatos: SessaoCandidata[]; sugestao: boolean }
  | { tipo: "SILENCIO" };

function enviarSeTiverTelefone(s: SessaoCandidata): DecisaoAtraso {
  if (s.telefone) return { tipo: "ENVIAR", sessao: s };
  return { tipo: "RESPONDER", texto: `${s.nome} não tem telefone válido no cadastro. Não enviei nada.` };
}

function perguntarAtraso(motivo: string, candidatos: SessaoCandidata[]): DecisaoAtraso {
  const comTelefone = candidatos.filter((s) => s.telefone);
  if (comTelefone.length === 0) return { tipo: "RESPONDER", texto: textoPergunta(motivo, []) };
  return { tipo: "PERGUNTAR", texto: textoPergunta(motivo, comTelefone), candidatos: comTelefone, sugestao: false };
}

// Sessões "próximas" do atraso, em ordem de início: não terminaram e começam
// em até 2 h. comAndamentoLongo=false deixa fora a que começou há mais de
// TOLERANCIA_ATRASO_MIN (para "a próxima": se a Dra. está atrasada, essa já
// não é a que espera).
function sessoesProximasAtraso(hoje: SessaoCandidata[], agora: Date, comAndamentoLongo: boolean): SessaoCandidata[] {
  const t = agora.getTime();
  return sessoesRestantesDoDia(hoje, agora)
    .filter((s) => s.inicio.getTime() <= t + JANELA_ATRASO_MIN * 60_000)
    .filter((s) => comAndamentoLongo || s.inicio.getTime() >= t - TOLERANCIA_ATRASO_MIN * 60_000)
    .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
}

// "A próxima é Ciclana, às 11h15. Devo enviar o aviso para Ciclana?" depois do motivo; sem
// próxima sessão, só o motivo e "não tem nenhuma outra sessão…".
function sugerirProxima(motivo: string, hoje: SessaoCandidata[], agora: Date, profissional: string | null): DecisaoAtraso {
  const proximas = sessoesProximasAtraso(hoje, agora, false).filter((s) => s.telefone);
  if (proximas.length === 0) {
    return { tipo: "RESPONDER", texto: comVocativo(profissional, `${motivo} Não tem nenhuma outra sessão nas próximas horas.`) };
  }
  const primeira = proximas[0].inicio.getTime();
  const mesmoHorario = proximas.filter((s) => s.inicio.getTime() === primeira);
  if (mesmoHorario.length > 1) {
    return perguntarAtraso(comVocativo(profissional, `${motivo} Há mais de uma sessão às ${formatarHoraConfirmacaoDia(mesmoHorario[0].inicio)}.`), mesmoHorario);
  }
  const s = mesmoHorario[0];
  return {
    tipo: "PERGUNTAR",
    texto: comVocativo(
      profissional,
      `${motivo} A próxima é ${primeiroNome(s.nome)}, às ${formatarHoraConfirmacaoDia(s.inicio)}. Devo enviar o aviso para ${primeiroNome(s.nome)}?`
    ),
    candidatos: [s],
    sugestao: true,
  };
}

// Quem avisar do atraso, entre as sessões de hoje (a realizar, com paciente):
//   - com nome: avisa direto só se a paciente tiver sessão próxima (em
//     andamento ou começando nas próximas 2 h); duas pacientes diferentes
//     com o nome → pergunta qual. Sem sessão hoje, ou só longe de agora →
//     diz isso e sugere a próxima sessão ("Devo enviar o aviso para…?");
//   - sem nome ("a próxima"): a próxima sessão do dia nas próximas 2 h,
//     contando a que começou há até TOLERANCIA_ATRASO_MIN; duas no mesmo
//     horário → pergunta qual; nenhuma → "não tem nenhuma sessão…".
export function decidirAvisoAtraso(p: {
  paciente: string | null;
  agora: Date;
  hoje: SessaoCandidata[];
  profissional?: string | null;
}): DecisaoAtraso {
  const { paciente, agora, hoje } = p;
  const profissional = p.profissional ?? null;

  if (paciente) {
    const proximasComNome = sessoesProximasAtraso(hoje, agora, true).filter((s) => casaNome(paciente, s.nome));
    // Uma sessão por paciente: a primeira próxima.
    const porPaciente = new Map<string, SessaoCandidata>();
    for (const s of proximasComNome) {
      const chave = s.pacienteId ?? s.nome;
      if (!porPaciente.has(chave)) porPaciente.set(chave, s);
    }
    const unicas = [...porPaciente.values()];
    if (unicas.length === 1) return enviarSeTiverTelefone(unicas[0]);
    if (unicas.length > 1) return perguntarAtraso(comVocativo(profissional, `há mais de uma paciente com "${paciente}" hoje.`), unicas);

    const restantesComNome = sessoesRestantesDoDia(hoje, agora)
      .filter((s) => casaNome(paciente, s.nome))
      .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
    const jaTeve = hoje.some((s) => casaNome(paciente, s.nome));
    const motivo =
      restantesComNome.length > 0
        ? `a sessão de ${paciente} é só às ${formatarHoraConfirmacaoDia(restantesComNome[0].inicio)}.`
        : jaTeve
          ? `${paciente} não tem mais sessão hoje.`
          : `${paciente} não tem sessão hoje.`;
    return sugerirProxima(motivo, hoje, agora, profissional);
  }

  const aSeguir = sessoesProximasAtraso(hoje, agora, false);
  if (aSeguir.length === 0) return { tipo: "RESPONDER", texto: comVocativo(profissional, "não tem nenhuma sessão nas próximas horas.") };
  const primeira = aSeguir[0].inicio.getTime();
  const mesmoHorario = aSeguir.filter((s) => s.inicio.getTime() === primeira);
  if (mesmoHorario.length === 1) return enviarSeTiverTelefone(mesmoHorario[0]);
  return perguntarAtraso(comVocativo(profissional, `há mais de uma sessão às ${formatarHoraConfirmacaoDia(mesmoHorario[0].inicio)}.`), mesmoHorario);
}

// "Estou atrasada 10 min" sem pedir aviso: oferece avisar a próxima paciente
// (mesma escolha de "a próxima" em decidirAvisoAtraso). Sem sessão próxima
// com telefone → silêncio (pode ser conversa normal).
export function decidirInformeAtraso(p: { agora: Date; hoje: SessaoCandidata[]; profissional?: string | null }): DecisaoAtraso {
  const profissional = p.profissional ?? null;
  const aSeguir = sessoesProximasAtraso(p.hoje, p.agora, false).filter((s) => s.telefone);
  if (aSeguir.length === 0) return { tipo: "SILENCIO" };
  const primeira = aSeguir[0].inicio.getTime();
  const mesmoHorario = aSeguir.filter((s) => s.inicio.getTime() === primeira);
  if (mesmoHorario.length > 1) {
    return perguntarAtraso(comVocativo(profissional, `há mais de uma sessão às ${formatarHoraConfirmacaoDia(mesmoHorario[0].inicio)}.`), mesmoHorario);
  }
  const s = mesmoHorario[0];
  return {
    tipo: "PERGUNTAR",
    texto: comVocativo(profissional, `quer que eu avise a próxima paciente, ${primeiroNome(s.nome)} (${formatarHoraConfirmacaoDia(s.inicio)})?`),
    candidatos: [s],
    sugestao: true,
  };
}

// Resposta curta a uma pergunta do atraso, sem IA. "sim", "pode", "isso",
// "avisa" (só na sugestão "Devo enviar o aviso…?") → SIM; "não" → NAO; qualquer
// outra coisa (outro nome, número da opção…) → null, segue para a IA.
const PALAVRAS_SIM = new Set(["sim", "s", "ss", "pode", "isso", "mesmo", "avisa", "avise", "avisar", "ela", "ok", "okay", "claro", "manda", "por", "favor", "pf", "pfv", "beleza", "essa", "a", "e"]);
const PALAVRAS_NAO_COMPLEMENTO = new Set(["nao", "n", "precisa", "deixa", "obrigada", "obrigado", "ok", "tudo", "bem", "avisa", "avise", "pode", "ninguem", "ela", "a", "e"]);
export function respostaSimNao(texto: string): "SIM" | "NAO" | null {
  const ps = semAcento(texto).split(/[^a-z]+/).filter(Boolean);
  if (ps.length === 0) return null;
  if (ps[0] === "nao" || (ps[0] === "n" && ps.length === 1)) {
    return ps.every((w) => PALAVRAS_NAO_COMPLEMENTO.has(w)) ? "NAO" : null;
  }
  return ps.every((w) => PALAVRAS_SIM.has(w)) && !ps.every((w) => w === "a" || w === "e") ? "SIM" : null;
}

export type PlanoAvisoAtraso =
  | { via: "livre"; texto: string }
  | { via: "modelo"; template: string; parametros: string[]; texto: string }
  | { via: "nao_enviar"; motivo: string; respostaEquipe: string };

// Janela aberta → texto livre. Fechada → modelo aviso_atraso, só com
// WHATSAPP_AVISO_ATRASO_MODELO_ATIVO=true; desligado → não envia e pede para
// a profissional avisar por ligação.
export function planejarAvisoAtraso(p: {
  sessao: SessaoCandidata;
  atrasoMin: number;
  janelaAberta: boolean;
  modeloAtivo: boolean;
}): PlanoAvisoAtraso {
  const tempo = textoTempoAtraso(p.atrasoMin);
  const novoHorario = novoHorarioAtraso(p.sessao.inicio, p.atrasoMin);
  const texto = textoAvisoAtraso(p.sessao.nome, tempo, novoHorario);
  if (p.janelaAberta) return { via: "livre", texto };
  if (!p.modeloAtivo) {
    return {
      via: "nao_enviar",
      motivo: `a janela de 24h está fechada e o modelo ${TEMPLATE_AVISO_ATRASO} ainda não está ativo`,
      respostaEquipe: textoAtrasoJanelaFechada(p.sessao.nome),
    };
  }
  return { via: "modelo", template: TEMPLATE_AVISO_ATRASO, parametros: [primeiroNome(p.sessao.nome), tempo, novoHorario], texto };
}

// Resposta (classificada pela IA como ESCOLHER_PACIENTE) a uma pergunta do
// atraso: número da opção → essa sessão; nome que está na lista → essa;
// outro nome → refaz a conferência com o nome novo (decidirAvisoAtraso).
// "sim"/"não" são tratados antes, sem IA (respostaSimNao).
export function decidirRespostaAtraso(p: {
  interpretacao: InterpretacaoComando;
  pendentes: SessaoCandidata[];
  agora: Date;
  hoje: SessaoCandidata[];
  profissional?: string | null;
}): DecisaoAtraso {
  const { interpretacao: i, pendentes, agora, hoje } = p;
  const validos = pendentes.filter((s) => s.id);
  if (i.opcao !== null) {
    const s = pendentes[i.opcao - 1];
    if (s?.id) return enviarSeTiverTelefone(s);
    return perguntarAtraso(s ? `A opção ${i.opcao} saiu da agenda.` : `Não há opção ${i.opcao}.`, validos);
  }
  if (i.paciente) {
    const naLista = validos.filter((s) => casaNome(i.paciente!, s.nome));
    if (naLista.length === 1) return enviarSeTiverTelefone(naLista[0]);
    return decidirAvisoAtraso({ paciente: i.paciente, agora, hoje, profissional: p.profissional });
  }
  return perguntarAtraso("Não entendi qual paciente.", validos);
}
