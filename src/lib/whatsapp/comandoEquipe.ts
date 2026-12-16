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

// Modelos de Utilidade. Os originais têm "Dra. Pâmela" fixo no corpo: só
// servem para pedido da Pâmela (WHATSAPP_NUMERO_PAMELA). Os _v2 dizem só
// "Dra." e servem para qualquer profissional (WHATSAPP_AVISO_SALA_V2_ATIVO).
export const TEMPLATE_AVISO_SALA = "aviso_dra_na_sala"; // botão URL https://meet.google.com/{{1}}
export const TEMPLATE_AVISO_SALA_SEM_LINK = "aviso_dra_na_sala_sem_link"; // presencial ou link fora do padrão
export const TEMPLATE_AVISO_SALA_V2 = "aviso_dra_na_sala_v2"; // botão URL https://meet.google.com/{{1}}
export const TEMPLATE_AVISO_SALA_SEM_LINK_V2 = "aviso_dra_na_sala_sem_link_v2";
// Resposta a quem pediu quando o modelo com o nome da Pâmela não pode ser usado.
export const TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL =
  "Não consegui avisar a paciente: a conversa dela no WhatsApp está fechada. Avise por ligação.";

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
  /\b(salas?|entr(a|ar|ou|e|em|ando|ei)|esper\w*|aguard\w*|cham\w*|avis\w*|cade|atrasad\w*)\b/;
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

// ---------------------------------------------------------------- interpretação (saída da IA)

// AVISAR_NA_SALA e ESCOLHER_PACIENTE: aviso de sala. CONSULTAR: pergunta sobre
// agenda/pacientes, respondida só com leitura do banco (consultaEquipe.ts).
// PEDIDO_ACAO: pedido para criar/alterar/confirmar/remarcar/cancelar/enviar
// algo: nunca é feito, vira resposta fixa + aviso à equipe.
export type AcaoComando = "AVISAR_NA_SALA" | "ESCOLHER_PACIENTE" | "CONSULTAR" | "PEDIDO_ACAO" | "NAO_ENTENDI";
const ACOES: AcaoComando[] = ["AVISAR_NA_SALA", "ESCOLHER_PACIENTE", "CONSULTAR", "PEDIDO_ACAO", "NAO_ENTENDI"];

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
  },
  required: ["acao", "paciente", "opcao", "consulta", "data", "incluirCanceladas"],
  additionalProperties: false,
} as const;

// Saída inválida conta como "não entendi" (nunca age no escuro). CONSULTAR
// sem tipo de consulta válido também.
export function normalizarInterpretacao(bruto: unknown): InterpretacaoComando {
  const naoEntendi: InterpretacaoComando = { acao: "NAO_ENTENDI", paciente: null, opcao: null, consulta: null, data: null, incluirCanceladas: false };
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
  return {
    acao,
    paciente,
    opcao,
    consulta: acao === "CONSULTAR" ? consulta : null,
    data: acao === "CONSULTAR" ? data : null,
    incluirCanceladas: acao === "CONSULTAR" && o.incluirCanceladas === true,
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

  // CONSULTAR e PEDIDO_ACAO são tratados antes (src/lib/ia/comandoEquipe.ts).
  if (i.acao === "NAO_ENTENDI" || i.acao === "CONSULTAR" || i.acao === "PEDIDO_ACAO") return { tipo: "NAO_ENTENDI" };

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

// Corpo dos modelos antigos (aviso_dra_na_sala*), com o nome fixo: é o que a
// paciente vê, gravado no histórico.
function textoAvisoSalaModeloAntigo(nome: string): string {
  return `Olá, ${primeiroNome(nome)}! A Dra. Pâmela já está na sala te esperando 😊`;
}

// Corpos dos modelos com botão, iguais aos da Meta (o histórico grava o que a
// paciente vê): aviso_dra_na_sala (aprovado) e aviso_dra_na_sala_v2.
function textoAvisoSalaModeloComLink(nome: string, v2: boolean): string {
  return v2
    ? `${textoAvisoSala(nome)}\n\n👇 Toque no botão abaixo para acessar.`
    : `${textoAvisoSalaModeloAntigo(nome)}.\n\nToque no botão abaixo para entrar na sessão.`;
}

export type PlanoAvisoSala =
  | { via: "livre"; texto: string; semLink: boolean }
  | { via: "modelo"; template: string; parametros: string[]; sufixoBotaoUrl: string | null; texto: string; semLink: boolean }
  // respostaEquipe: texto exato para quem pediu (senão, o padrão com o motivo).
  | { via: "nao_enviar"; motivo: string; respostaEquipe?: string };

// Janela aberta → texto livre (com o link, se online), para qualquer
// profissional. Fechada → modelo de Utilidade, com botão do Meet se o link
// estiver no padrão, senão a variante sem link:
//   - WHATSAPP_AVISO_SALA_V2_ATIVO=true → modelos _v2 (sem nome), para todas;
//   - senão, pedido da Pâmela → modelos antigos (com o nome dela), só com
//     WHATSAPP_AVISO_SALA_MODELO_ATIVO=true, como antes;
//   - senão (outra profissional) → não envia: o modelo antigo diria
//     "Dra. Pâmela" para a paciente de outra profissional.
// pedidoDaPamela e modeloV2Ativo têm padrão "como antes da v2".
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

  if (janelaAberta) {
    return { via: "livre", texto: link ? `${base}\n\nLink da sessão: ${link}` : base, semLink };
  }

  let modelos: { comLink: string; semLink: string; corpo: string; corpoComLink: string; botao: string };
  if (modeloV2Ativo) {
    modelos = {
      comLink: TEMPLATE_AVISO_SALA_V2,
      semLink: TEMPLATE_AVISO_SALA_SEM_LINK_V2,
      corpo: base,
      corpoComLink: textoAvisoSalaModeloComLink(sessao.nome, true),
      botao: "Entrar na sessão",
    };
  } else if (!pedidoDaPamela) {
    return {
      via: "nao_enviar",
      motivo: `a janela de 24h está fechada, o pedido não é da Pâmela e o modelo ${TEMPLATE_AVISO_SALA_V2} ainda não está ativo`,
      respostaEquipe: TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL,
    };
  } else if (!modeloAtivo) {
    return { via: "nao_enviar", motivo: `a janela de 24h está fechada e o modelo ${TEMPLATE_AVISO_SALA} ainda não está ativo` };
  } else {
    modelos = {
      comLink: TEMPLATE_AVISO_SALA,
      semLink: TEMPLATE_AVISO_SALA_SEM_LINK,
      corpo: textoAvisoSalaModeloAntigo(sessao.nome),
      corpoComLink: textoAvisoSalaModeloComLink(sessao.nome, false),
      botao: "Entrar na Sessão",
    };
  }

  const codigo = sessao.ehOnline ? codigoReuniaoMeet(link) : null;
  if (codigo) {
    return {
      via: "modelo",
      template: modelos.comLink,
      parametros: [primeiroNome(sessao.nome)],
      sufixoBotaoUrl: codigo,
      // Corpo do modelo (o que a paciente vê), mais o link do botão.
      texto: `${modelos.corpoComLink}\n[botão ${modelos.botao}: ${link}]`,
      semLink: false,
    };
  }
  return {
    via: "modelo",
    template: modelos.semLink,
    parametros: [primeiroNome(sessao.nome)],
    sufixoBotaoUrl: null,
    texto: modelos.corpo,
    semLink: Boolean(sessao.ehOnline),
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
  pergunta: { criadoEm: Date; candidatos: string[] } | null;
  agora: Date;
  hoje: SessaoCandidata[];
}): SessaoCandidata[] | null {
  if (p.estado !== ESTADO_COMANDO_PENDENTE || !p.pergunta) return null;
  if (p.agora.getTime() - p.pergunta.criadoEm.getTime() > VALIDADE_PERGUNTA_MS) return null;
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
