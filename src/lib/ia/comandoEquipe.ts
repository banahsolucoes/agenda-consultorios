import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";
import { registrarLog } from "@/lib/auditoria";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { montarHistorico } from "@/lib/ia/leadRegras";
import { TIMEZONE } from "@/lib/timezone";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { limitesDoDiaSP } from "@/lib/whatsapp/confirmacaoDiaEnvio";
import { conversaJanelaAberta } from "@/lib/whatsapp/linksDia";
import { enviarMensagemLivre, enviarTemplateCorpo, enviarTemplateCorpoBotaoUrl } from "@/lib/whatsapp/enviarMensagem";
import type { CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";
import { gravarSaidaNaConversaDoPaciente } from "@/lib/whatsapp/historicoConsultorio";
import { enviarAvisoEquipe } from "@/lib/whatsapp/avisoEquipe";
import { responderConsultaEquipe } from "@/lib/ia/consultaEquipe";
import {
  LOG_CONSULTA_EQUIPE,
  LOG_PEDIDO_ACAO_EQUIPE,
  TEXTO_PEDIDO_ACAO,
  blocoCalendario,
  podeSerConsultaOuPedido,
  textoAvisoPedidoAcao,
} from "@/lib/whatsapp/consultaEquipe";
import {
  AVISO_REPETIDO_MS,
  ESTADO_COMANDO_PENDENTE,
  INTERPRETACAO_SCHEMA,
  LOG_AVISO_ATRASO,
  LOG_AVISO_SALA,
  LOG_COMANDO_NAO_ENTENDIDO,
  LOG_COMANDO_PERGUNTA,
  TEXTO_ATRASO_NINGUEM_AVISADO,
  TIPO_MENSAGEM_AVISO_ATRASO,
  TIPO_MENSAGEM_AVISO_SALA,
  TIPO_MENSAGEM_COMANDO_EQUIPE,
  VALIDADE_PERGUNTA_ATRASO_MS,
  avisoAtrasoModeloAtivo,
  decidirAvisoAtraso,
  decidirInformeAtraso,
  decidirRespostaAtraso,
  minutosDoTexto,
  nomeProfissional,
  planejarAvisoAtraso,
  respostaSimNao,
  textoConfirmacaoAtraso,
  textoPerguntaTempoAtraso,
  type DecisaoAtraso,
  avisoSalaModeloAtivo,
  avisoSalaV2Ativo,
  decidirComando,
  ehNumeroPamela,
  ehTextoComandoEquipe,
  normalizarInterpretacao,
  podeSerPedidoDeAviso,
  pendentesDaPergunta,
  planejarAvisoSala,
  textoConfirmacaoEquipe,
  type InterpretacaoComando,
  type SessaoCandidata,
} from "@/lib/whatsapp/comandoEquipe";

// Comandos e consultas da equipe pelo WhatsApp do consultório
// (ARCHITECTURE.md §10.23). Chamado pelo webhook via after() para mensagem de
// número de WHATSAPP_NUMEROS_EQUIPE no canal do consultório. Nunca lança.
// Consultas são só leitura (src/lib/ia/consultaEquipe.ts); pedido de mudança
// nunca é feito: resposta fixa + aviso à equipe.

export const CAMINHO_PROMPT_COMANDOS = "src/lib/whatsapp/prompts/comandos-equipe.md";
const ANTHROPIC_TIMEOUT_MS = 20_000;
const HISTORICO_COMANDO = 6;
const TEXTO_FALHA_IA = "Não consegui interpretar agora (falha na IA). Não enviei nada, pode tentar de novo?";
const TEXTO_FALHA_CONSULTA = "Não consegui consultar a agenda agora. Pode tentar de novo em instantes?";

type CanalLead = Extract<CanalWhatsAppResolvido, { tipo: "LEAD" }>;

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

let promptEmCache: string | null = null;
function carregarPrompt(): string | null {
  if (promptEmCache) return promptEmCache;
  try {
    promptEmCache = readFileSync(path.join(process.cwd(), CAMINHO_PROMPT_COMANDOS), "utf8");
    return promptEmCache;
  } catch (erro) {
    console.error(`[comando equipe] não foi possível ler ${CAMINHO_PROMPT_COMANDOS}:`, mensagemDeErro(erro));
    return null;
  }
}

export interface ComandoEquipeParams {
  clinicaId: string;
  conversaId: string; // conversa EQUIPE do número da equipe
  mensagemId: string;
  telefoneEquipe: string;
  canal: CanalLead;
}

export async function processarComandoEquipe(params: ComandoEquipeParams): Promise<void> {
  try {
    await processar(params);
  } catch (erro) {
    console.error(`[comando equipe] falha inesperada (conversa ${params.conversaId}):`, mensagemDeErro(erro));
  }
}

// Sessões a realizar de hoje (SP) com paciente, para escolher quem avisar.
export async function carregarSessoesDeHoje(clinicaId: string, agora: Date): Promise<SessaoCandidata[]> {
  const limites = limitesDoDiaSP(agora.toLocaleDateString("en-CA", { timeZone: TIMEZONE }));
  if (!limites) return [];
  const sessoes = await prisma.agendamento.findMany({
    where: {
      clinicaId,
      inicio: { gte: limites.inicio, lt: limites.fim },
      status: { in: ["AGENDADA", "REAGENDADA"] },
      arquivada: false,
      pacienteId: { not: null },
    },
    select: {
      id: true,
      pacienteId: true,
      inicio: true,
      duracaoMin: true,
      linkMeet: true,
      tipoSessao: { select: { ehOnline: true } },
      paciente: { select: { nome: true, telefone: true, tipoSessao: { select: { ehOnline: true } } } },
    },
    orderBy: { inicio: "asc" },
  });
  return sessoes
    .filter((s) => s.paciente)
    .map((s) => ({
      id: s.id,
      pacienteId: s.pacienteId,
      inicio: s.inicio,
      duracaoMin: s.duracaoMin,
      nome: s.paciente!.nome,
      telefone: s.paciente!.telefone ? normalizarTelefoneE164(s.paciente!.telefone) : null,
      ehOnline: s.tipoSessao?.ehOnline ?? s.paciente!.tipoSessao?.ehOnline ?? null,
      linkMeet: s.linkMeet,
    }));
}

// Pergunta pendente gravada no log WHATSAPP_COMANDO_PERGUNTA. acao ausente =
// aviso de sala; "AVISAR_ATRASO" leva o tempo e a etapa, e vale só 15 min:
//   lista    — "Qual paciente devo avisar?" (número ou nome);
//   sugestao — "A próxima é Ciclana… Devo enviar o aviso para Ciclana?" ou
//              "quer que eu avise a próxima paciente, Ciclana (11h15)?" (sim/não/outro nome);
//   tempo    — "Quantos minutos de atraso…?" (sessão já escolhida).
type EtapaAtraso = "lista" | "sugestao" | "tempo";
interface PerguntaPendente {
  criadoEm: Date;
  candidatos: string[];
  validadeMs?: number;
  acao: "AVISAR_NA_SALA" | "AVISAR_ATRASO";
  atrasoMin: number | null;
  etapa: EtapaAtraso;
}

async function carregarPergunta(conversaId: string): Promise<PerguntaPendente | null> {
  const log = await prisma.logAuditoria.findFirst({
    where: { acao: LOG_COMANDO_PERGUNTA, detalhe: { contains: conversaId } },
    orderBy: { criadoEm: "desc" },
    select: { criadoEm: true, detalhe: true },
  });
  if (!log?.detalhe) return null;
  try {
    const dado = JSON.parse(log.detalhe) as { conversaId?: string; candidatos?: unknown; acao?: unknown; atrasoMin?: unknown; etapa?: unknown };
    if (dado.conversaId !== conversaId || !Array.isArray(dado.candidatos)) return null;
    const atraso = dado.acao === "AVISAR_ATRASO";
    return {
      criadoEm: log.criadoEm,
      candidatos: dado.candidatos.filter((c): c is string => typeof c === "string"),
      validadeMs: atraso ? VALIDADE_PERGUNTA_ATRASO_MS : undefined,
      acao: atraso ? "AVISAR_ATRASO" : "AVISAR_NA_SALA",
      atrasoMin: atraso && typeof dado.atrasoMin === "number" ? dado.atrasoMin : null,
      etapa: dado.etapa === "sugestao" || dado.etapa === "tempo" ? dado.etapa : "lista",
    };
  } catch {
    return null;
  }
}

function blocoSituacao(pendentes: SessaoCandidata[] | null, agora: Date, etapa: EtapaAtraso | null = null): string {
  const linhas = ["## Situação", blocoCalendario(agora)];
  if (!pendentes) return [...linhas, "- Pergunta pendente: não"].join("\n");
  if (etapa === "tempo") {
    return [...linhas, `- Pergunta pendente: sim ("Quantos minutos de atraso devo dizer para ${pendentes[0].nome}?")`].join("\n");
  }
  if (etapa === "sugestao") {
    return [...linhas, `- Pergunta pendente: sim ("Devo enviar o aviso de atraso para ${pendentes[0].nome}?"), com 1 opção:`, `  1) ${pendentes[0].nome}`].join("\n");
  }
  return [
    ...linhas,
    `- Pergunta pendente: sim ("qual paciente devo avisar?"), com ${pendentes.length} opções:`,
    ...pendentes.map((s, i) => `  ${i + 1}) ${s.nome}`),
  ].join("\n");
}

async function interpretar(
  conversaId: string,
  pendentes: SessaoCandidata[] | null,
  agora: Date,
  etapa: EtapaAtraso | null = null
): Promise<InterpretacaoComando | "falha"> {
  const prompt = carregarPrompt();
  if (!prompt) return "falha";
  // Entradas sem texto (áudio, figurinha...) ficam fora: não são comando e só
  // confundiriam a interpretação.
  const recentes = await prisma.mensagemWhatsapp.findMany({
    where: { conversaId, OR: [{ direcao: { not: "entrada" } }, { tipo: "text" }] },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    take: HISTORICO_COMANDO,
    select: { direcao: true, texto: true, tipo: true },
  });
  const turnos = montarHistorico(recentes.reverse(), HISTORICO_COMANDO);
  if (turnos.length === 0 || turnos[turnos.length - 1].role !== "user") return { acao: "NAO_ENTENDI", paciente: null, opcao: null };
  try {
    const client = new Anthropic({ timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 1 });
    const response = await client.messages.create({
      model: MODELO,
      max_tokens: 256,
      system: `${prompt}\n\n${blocoSituacao(pendentes, agora, etapa)}`,
      output_config: { format: { type: "json_schema", schema: INTERPRETACAO_SCHEMA } },
      messages: turnos,
    });
    const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    return normalizarInterpretacao(textBlock?.text ?? null);
  } catch (erro) {
    console.error(`[comando equipe] falha na API da Anthropic (conversa ${conversaId}):`, mensagemDeErro(erro));
    return "falha";
  }
}

async function processar(params: ComandoEquipeParams): Promise<void> {
  const { clinicaId, conversaId, mensagemId, telefoneEquipe, canal } = params;
  const agora = new Date();

  const conversa = await prisma.conversaWhatsapp.findUnique({ where: { id: conversaId }, select: { estado: true } });
  if (!conversa) return;
  // Rajada: só a última mensagem de texto. Áudio, figurinha etc. depois do
  // pedido não o cancelam.
  const ultimaEntrada = await prisma.mensagemWhatsapp.findFirst({
    where: { conversaId, direcao: "entrada", tipo: "text" },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    select: { id: true, texto: true, tipo: true },
  });
  if (!ultimaEntrada || ultimaEntrada.id !== mensagemId || !ehTextoComandoEquipe(ultimaEntrada)) return;

  const hoje = await carregarSessoesDeHoje(clinicaId, agora);
  const pergunta = await carregarPergunta(conversaId);
  const pendentes = pendentesDaPergunta({ estado: conversa.estado, pergunta, agora, hoje });
  const perguntaAtraso = pendentes && pergunta?.acao === "AVISAR_ATRASO" ? pergunta : null;
  const profissional = nomeProfissional(telefoneEquipe);
  const responder = (texto: string) => responderEquipe({ conversaId, telefoneEquipe, canal, texto });
  const definirEstado = (estado: string) =>
    prisma.conversaWhatsapp.update({ where: { id: conversaId }, data: { estado } });

  const gravarPerguntaAtraso = async (texto: string, candidatos: SessaoCandidata[], etapa: EtapaAtraso, atrasoMin: number | null) => {
    await definirEstado(ESTADO_COMANDO_PENDENTE);
    await registrarLog(
      clinicaId,
      null,
      LOG_COMANDO_PERGUNTA,
      JSON.stringify({ conversaId, pedido: ultimaEntrada.texto, candidatos: candidatos.map((s) => s.id), acao: "AVISAR_ATRASO", atrasoMin, etapa })
    );
    await responder(texto);
  };

  // Aviso de atraso (§10.32): grava a pergunta, avisa ou só responde. Sem o
  // tempo, pergunta "quantos minutos?" antes de enviar (o novo horário
  // depende dele).
  const tratarAtraso = async (decisao: DecisaoAtraso, atrasoMin: number | null) => {
    console.log("[comando equipe] aviso de atraso", { conversaId, decisao: decisao.tipo, atrasoMin });
    if (decisao.tipo === "SILENCIO") {
      await definirEstado("aberta");
      await registrarLog(clinicaId, null, LOG_COMANDO_NAO_ENTENDIDO, `Informe de atraso sem sessão próxima, sem resposta: "${ultimaEntrada.texto}"`);
      return;
    }
    if (decisao.tipo === "PERGUNTAR") {
      await gravarPerguntaAtraso(decisao.texto, decisao.candidatos, decisao.sugestao ? "sugestao" : "lista", atrasoMin);
      return;
    }
    if (decisao.tipo === "RESPONDER") {
      await definirEstado("aberta");
      await registrarLog(clinicaId, null, LOG_AVISO_ATRASO, `Nada enviado. Pedido: "${ultimaEntrada.texto}" | Resposta: "${decisao.texto}"`);
      await responder(decisao.texto);
      return;
    }
    if (atrasoMin === null) {
      await gravarPerguntaAtraso(textoPerguntaTempoAtraso(decisao.sessao.nome, profissional), [decisao.sessao], "tempo", null);
      return;
    }
    await definirEstado("aberta");
    await responder(await avisarAtraso({ clinicaId, canal, sessao: decisao.sessao, atrasoMin, pedido: ultimaEntrada.texto, agora }));
  };

  // Resposta "sim"/"não" (ou os minutos) à pergunta do atraso: sem IA.
  if (perguntaAtraso && pendentes) {
    const resposta = respostaSimNao(ultimaEntrada.texto ?? "");
    const minutos = perguntaAtraso.etapa === "tempo" ? minutosDoTexto(ultimaEntrada.texto ?? "") : null;
    if (minutos !== null) {
      const sessao = pendentes[0];
      await tratarAtraso(
        sessao?.id ? { tipo: "ENVIAR", sessao } : { tipo: "RESPONDER", texto: "Essa sessão saiu da agenda. Não enviei nada." },
        minutos
      );
      return;
    }
    if (resposta === "NAO") {
      await definirEstado("aberta");
      await registrarLog(clinicaId, null, LOG_AVISO_ATRASO, `Nada enviado: a profissional respondeu "${ultimaEntrada.texto}" à pergunta.`);
      await responder(TEXTO_ATRASO_NINGUEM_AVISADO);
      return;
    }
    if (resposta === "SIM" && perguntaAtraso.etapa === "sugestao") {
      const sugerida = pendentes[0];
      await tratarAtraso(
        sugerida?.id ? { tipo: "ENVIAR", sessao: sugerida } : { tipo: "RESPONDER", texto: "Essa sessão saiu da agenda. Não enviei nada." },
        perguntaAtraso.atrasoMin
      );
      return;
    }
  }

  // Conversa normal (sem falar de sala, entrar, esperar, chamar, avisar, nem
  // de agenda, sessão, paciente, pacote, confirmação) não vai para a IA:
  // silêncio, só o log.
  if (!pendentes && !podeSerPedidoDeAviso(ultimaEntrada.texto) && !podeSerConsultaOuPedido(ultimaEntrada.texto)) {
    await registrarLog(clinicaId, null, LOG_COMANDO_NAO_ENTENDIDO, `Mensagem da equipe sem comando, sem resposta: "${ultimaEntrada.texto}"`);
    return;
  }

  const interpretacao = await interpretar(conversaId, pendentes, agora, perguntaAtraso?.etapa ?? null);

  if (interpretacao === "falha") {
    await responder(TEXTO_FALHA_IA);
    return;
  }

  // Pergunta sobre agenda/pacientes: só leitura. Descarta uma pergunta "qual
  // paciente devo avisar?" pendente.
  if (interpretacao.acao === "CONSULTAR") {
    let resposta: string;
    try {
      resposta = await responderConsultaEquipe({ clinicaId, interpretacao, agora });
    } catch (erro) {
      console.error(`[comando equipe] falha na consulta (conversa ${conversaId}):`, mensagemDeErro(erro));
      resposta = TEXTO_FALHA_CONSULTA;
    }
    await definirEstado("aberta");
    await responder(resposta);
    await registrarLog(
      clinicaId,
      null,
      LOG_CONSULTA_EQUIPE,
      `Pergunta de ${telefoneEquipe}: "${ultimaEntrada.texto}" | Consulta: ${interpretacao.consulta}` +
        `${interpretacao.paciente ? `, paciente "${interpretacao.paciente}"` : ""}${interpretacao.data ? `, dia ${interpretacao.data}` : ""}` +
        ` | Resposta: "${resposta}"`
    );
    console.log("[comando equipe] consulta respondida", { conversaId, consulta: interpretacao.consulta });
    return;
  }

  // Pedido de criar/alterar/confirmar/remarcar/cancelar/enviar: nada é feito.
  if (interpretacao.acao === "PEDIDO_ACAO") {
    await definirEstado("aberta");
    await responder(TEXTO_PEDIDO_ACAO);
    const avisos = await enviarAvisoEquipe(textoAvisoPedidoAcao(telefoneEquipe, ultimaEntrada.texto));
    await registrarLog(
      clinicaId,
      null,
      LOG_PEDIDO_ACAO_EQUIPE,
      `Pedido de ${telefoneEquipe}: "${ultimaEntrada.texto}" | Resposta: "${TEXTO_PEDIDO_ACAO}" | Aviso à equipe: ${
        avisos.length === 0 ? "não enviado (WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO vazio)" : avisos.every((a) => a.sucesso) ? "enviado" : "falhou"
      }`
    );
    return;
  }

  // Pergunta "quantos minutos?" pendente e a IA leu o tempo sem nome novo:
  // vale a sessão já escolhida.
  if (
    interpretacao.acao === "AVISAR_ATRASO" &&
    perguntaAtraso?.etapa === "tempo" &&
    pendentes?.[0]?.id &&
    !interpretacao.paciente &&
    interpretacao.atrasoMin
  ) {
    await tratarAtraso({ tipo: "ENVIAR", sessao: pendentes[0] }, interpretacao.atrasoMin);
    return;
  }
  if (interpretacao.acao === "INFORMAR_ATRASO") {
    await tratarAtraso(decidirInformeAtraso({ agora, hoje, profissional }), interpretacao.atrasoMin ?? null);
    return;
  }
  if (interpretacao.acao === "AVISAR_ATRASO") {
    await tratarAtraso(decidirAvisoAtraso({ paciente: interpretacao.paciente, agora, hoje, profissional }), interpretacao.atrasoMin ?? null);
    return;
  }
  if (interpretacao.acao === "ESCOLHER_PACIENTE" && perguntaAtraso && perguntaAtraso.etapa !== "tempo" && pendentes) {
    await tratarAtraso(decidirRespostaAtraso({ interpretacao, pendentes, agora, hoje, profissional }), perguntaAtraso.atrasoMin);
    return;
  }

  const decisao = decidirComando({ interpretacao, agora, hoje, pendentes });
  console.log("[comando equipe] decisão", { conversaId, acao: interpretacao.acao, decisao: decisao.tipo });

  // Não é comando (a equipe também conversa por esse número): nenhuma
  // resposta, só o log.
  if (decisao.tipo === "NAO_ENTENDI") {
    await definirEstado("aberta");
    await registrarLog(clinicaId, null, LOG_COMANDO_NAO_ENTENDIDO, `Mensagem da equipe sem comando, sem resposta: "${ultimaEntrada.texto}"`);
    return;
  }

  if (decisao.tipo === "PERGUNTAR") {
    if (decisao.candidatos.length > 0) {
      await definirEstado(ESTADO_COMANDO_PENDENTE);
      await registrarLog(
        clinicaId,
        null,
        LOG_COMANDO_PERGUNTA,
        JSON.stringify({ conversaId, pedido: ultimaEntrada.texto, candidatos: decisao.candidatos.map((s) => s.id) })
      );
    } else {
      await definirEstado("aberta");
    }
    await responder(decisao.texto);
    return;
  }

  await definirEstado("aberta");
  await responder(
    await avisarPaciente({ clinicaId, canal, sessao: decisao.sessao, pedido: ultimaEntrada.texto, agora, telefoneEquipe })
  );
}

// Envia o aviso à paciente e devolve o texto da resposta à equipe.
async function avisarPaciente(p: {
  clinicaId: string;
  canal: CanalLead;
  sessao: SessaoCandidata;
  pedido: string;
  agora: Date;
  telefoneEquipe: string;
}): Promise<string> {
  const { clinicaId, canal, sessao, agora } = p;
  const telefone = sessao.telefone!;

  const repetido = await prisma.mensagemWhatsapp.findFirst({
    where: { agendamentoId: sessao.id, tipo: TIPO_MENSAGEM_AVISO_SALA, criadoEm: { gt: new Date(agora.getTime() - AVISO_REPETIDO_MS) } },
    select: { criadoEm: true },
  });
  if (repetido) {
    const min = Math.max(1, Math.round((agora.getTime() - repetido.criadoEm.getTime()) / 60_000));
    return `Já avisei ${sessao.nome} há ${min} min. Não enviei de novo.`;
  }

  const conversaAberta = await conversaAbertaDaPaciente(clinicaId, canal, telefone, agora);
  const plano = planejarAvisoSala({
    sessao,
    janelaAberta: Boolean(conversaAberta),
    modeloAtivo: avisoSalaModeloAtivo(),
    modeloV2Ativo: avisoSalaV2Ativo(),
    pedidoDaPamela: ehNumeroPamela(p.telefoneEquipe),
  });

  if (plano.via === "nao_enviar") {
    await registrarLog(clinicaId, null, LOG_AVISO_SALA, `NÃO enviado para ${sessao.nome} (sessão ${sessao.id}): ${plano.motivo}. Pedido: "${p.pedido}"`);
    return plano.respostaEquipe ?? `Não consegui avisar ${sessao.nome}: ${plano.motivo}. Não enviei nada.`;
  }

  const resultado =
    plano.via === "livre"
      ? await enviarMensagemLivre(telefone, plano.texto, canal)
      : plano.sufixoBotaoUrl
        ? await enviarTemplateCorpoBotaoUrl(telefone, plano.template, plano.parametros, plano.sufixoBotaoUrl, canal)
        : await enviarTemplateCorpo(telefone, plano.template, plano.parametros, canal);
  if (!resultado.sucesso) {
    await registrarLog(clinicaId, null, LOG_AVISO_SALA, `FALHA ao avisar ${sessao.nome} (sessão ${sessao.id}): ${resultado.erro}`);
    return `Não consegui avisar ${sessao.nome}: ${resultado.erro ?? "falha no envio"}.`;
  }

  try {
    await gravarSaidaNaConversaDoPaciente({
      clinicaId,
      canalWhatsAppId: canal.canalId,
      pacienteId: sessao.pacienteId ?? null,
      telefones: [conversaAberta?.modo === "LEAD" ? conversaAberta.telefone : null, resultado.waId ?? null, telefone],
      texto: plano.texto,
      tipo: TIPO_MENSAGEM_AVISO_SALA,
      wamid: resultado.wamid ?? null,
      agendamentoId: sessao.id,
    });
  } catch (erro) {
    console.error("[comando equipe] aviso enviado, mas falhou ao gravar no histórico", { agendamentoId: sessao.id, erro: mensagemDeErro(erro) });
  }
  await registrarLog(
    clinicaId,
    null,
    LOG_AVISO_SALA,
    `Aviso "Dra. na sala" enviado para ${sessao.nome} (sessão ${sessao.id}, ${plano.via === "livre" ? "texto livre" : `modelo ${plano.template}`}). Pedido: "${p.pedido}"`
  );
  console.log("[comando equipe] aviso de sala enviado", { agendamentoId: sessao.id, via: plano.via });
  return textoConfirmacaoEquipe(sessao.nome, plano);
}

// Avisa a paciente do atraso da Dra. e devolve o texto da resposta à equipe.
// Saída automática (TIPOS_SAIDA_AUTOMATICA): não conta como humano (regra
// das 24h) e não cala a IA paciente.
async function avisarAtraso(p: {
  clinicaId: string;
  canal: CanalLead;
  sessao: SessaoCandidata;
  atrasoMin: number;
  pedido: string;
  agora: Date;
}): Promise<string> {
  const { clinicaId, canal, sessao, agora } = p;
  const telefone = sessao.telefone!;
  const conversaAberta = await conversaAbertaDaPaciente(clinicaId, canal, telefone, agora);
  const plano = planejarAvisoAtraso({
    sessao,
    atrasoMin: p.atrasoMin,
    janelaAberta: Boolean(conversaAberta),
    modeloAtivo: avisoAtrasoModeloAtivo(),
  });

  if (plano.via === "nao_enviar") {
    await registrarLog(clinicaId, null, LOG_AVISO_ATRASO, `NÃO enviado para ${sessao.nome} (sessão ${sessao.id}): ${plano.motivo}. Pedido: "${p.pedido}"`);
    return plano.respostaEquipe;
  }

  const resultado =
    plano.via === "livre"
      ? await enviarMensagemLivre(telefone, plano.texto, canal)
      : await enviarTemplateCorpo(telefone, plano.template, plano.parametros, canal);
  if (!resultado.sucesso) {
    await registrarLog(clinicaId, null, LOG_AVISO_ATRASO, `FALHA ao avisar ${sessao.nome} (sessão ${sessao.id}): ${resultado.erro}`);
    return `Não consegui avisar ${sessao.nome}: ${resultado.erro ?? "falha no envio"}.`;
  }

  try {
    await gravarSaidaNaConversaDoPaciente({
      clinicaId,
      canalWhatsAppId: canal.canalId,
      pacienteId: sessao.pacienteId ?? null,
      telefones: [conversaAberta?.modo === "LEAD" ? conversaAberta.telefone : null, resultado.waId ?? null, telefone],
      texto: plano.texto,
      tipo: TIPO_MENSAGEM_AVISO_ATRASO,
      wamid: resultado.wamid ?? null,
      agendamentoId: sessao.id,
    });
  } catch (erro) {
    console.error("[comando equipe] aviso de atraso enviado, mas falhou ao gravar no histórico", { agendamentoId: sessao.id, erro: mensagemDeErro(erro) });
  }
  await registrarLog(
    clinicaId,
    null,
    LOG_AVISO_ATRASO,
    `Aviso de atraso enviado para ${sessao.nome} (sessão ${sessao.id}, ${plano.via === "livre" ? "texto livre" : `modelo ${plano.template}`}). Pedido: "${p.pedido}"`
  );
  return textoConfirmacaoAtraso(sessao.nome);
}

async function conversaAbertaDaPaciente(clinicaId: string, canal: CanalLead, telefone: string, agora: Date) {
  const conversas = await prisma.conversaWhatsapp.findMany({
    where: { clinicaId, canalWhatsAppId: canal.canalId, janelaAbertaAte: { gt: agora } },
    select: { id: true, telefone: true, janelaAbertaAte: true, modo: true },
  });
  return conversaJanelaAberta(telefone, conversas, agora);
}

// Resposta à equipe: a janela do número da equipe está aberta (acabou de
// escrever). Gravada na conversa EQUIPE.
async function responderEquipe(p: { conversaId: string; telefoneEquipe: string; canal: CanalLead; texto: string }) {
  const resultado = await enviarMensagemLivre(p.telefoneEquipe, p.texto, p.canal);
  if (!resultado.sucesso) {
    console.error("[comando equipe] falha ao responder a equipe", { conversaId: p.conversaId, erro: resultado.erro });
    return;
  }
  await prisma.mensagemWhatsapp.create({
    data: {
      conversaId: p.conversaId,
      direcao: "saida",
      texto: p.texto,
      tipo: TIPO_MENSAGEM_COMANDO_EQUIPE,
      respondidaPorIa: true,
      wamid: resultado.wamid ?? null,
    },
  });
  await prisma.conversaWhatsapp.update({ where: { id: p.conversaId }, data: { ultimaMensagemEm: new Date() } });
}
