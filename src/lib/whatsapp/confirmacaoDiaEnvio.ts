import { prisma } from "@/lib/prisma";
import { criarDataSP } from "@/lib/timezone";
import { primeiroNome } from "@/lib/templatesMensagem";
import { enfileirar } from "@/lib/sincronizacao";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { canalDeEnvioDaConversa, type CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";
import { enviarMensagemLivre, enviarTemplateCorpo } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import { enviarNotificacaoHumano } from "@/lib/ia/responderWhatsapp";
import { consultarHumanoRecente } from "@/lib/ia/responderLead";
import { ESPERA_RAJADA_MS, ESTADO_AGUARDANDO_HUMANO, motivoBloqueioCanalLead } from "@/lib/ia/leadRegras";
import { resumirPreferenciaReagendamento } from "@/lib/ia/resumirPreferencia";
import { classificarRespostaConfirmacao } from "@/lib/ia/classificarRespostaConfirmacao";
import { agendarLinkMeetAposSim } from "@/lib/whatsapp/linkMeetAutoEnvio";
import {
  ESTADO_REAGENDAMENTO,
  TEMPLATE_CONFIRMACAO_DIA,
  TEMPLATE_CONFIRMACAO_DIA_V2,
  TEXTO_REAGENDAMENTO_FINAL,
  TIPO_MENSAGEM_CONFIRMACAO_DIA,
  TIPO_MENSAGEM_CONFIRMACAO_DIA_SIM,
  TIPO_MENSAGEM_REAGENDAMENTO_FINAL,
  TIPO_MENSAGEM_REAGENDAMENTO_PERGUNTA,
  TIPOS_PEDIDO_CONFIRMACAO,
  calcularPrazoConfirmacao,
  classificarRespostaDigitada,
  confirmacaoDiaAtiva,
  decidirClassificacao,
  decidirRespostaConfirmacao,
  formatarDataConfirmacaoDia,
  formatarHoraConfirmacaoDia,
  formatarHorarioLimite,
  lerPayloadConfirmacaoDia,
  mensagensRespostaSim,
  modeloConfirmacaoDiaV2Ativo,
  motivoForaConfirmacaoDia,
  parametrosModeloConfirmacaoDia,
  payloadsBotoesConfirmacaoDia,
  respostaPeloTextoDoBotao,
  textoModeloConfirmacaoDia,
  textoReagendamentoPergunta,
  type RespostaConfirmacao,
} from "@/lib/whatsapp/confirmacaoDia";

// Confirmação do dia (ARCHITECTURE.md §10.18): prévia e envio (rota
// /api/whatsapp/confirmacao-dia) e tratamento das respostas (webhook, canal
// do consultório). Logs nunca imprimem token: o envio passa por
// postarMensagem, que só loga telefone + erro da Meta.

const DIA_MS = 24 * 60 * 60 * 1000;

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

// "YYYY-MM-DD" → [início do dia SP, início do dia seguinte SP). null se inválida.
export function limitesDoDiaSP(dataISO: string): { inicio: Date; fim: Date } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataISO ?? "");
  if (!m) return null;
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const inicio = criarDataSP(ano, mes, dia, 0, 0, 0);
  const conferido = new Date(inicio.getTime() + 12 * 60 * 60 * 1000); // meio-dia, longe de virada
  if (
    conferido.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) !== dataISO
  ) {
    return null;
  }
  return { inicio, fim: new Date(inicio.getTime() + DIA_MS) };
}

async function canalDoConsultorio() {
  return prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true, ativo: true },
  });
}

// ---------------------------------------------------------------------------
// Prévia

export interface LinhaPrevia {
  agendamentoId: string;
  nome: string;
  horario: string; // "14h30"
  telefone: string | null;
  motivo: string | null; // null = será avisada
}

export interface PreviaConfirmacaoDia {
  ativa: boolean;
  data: string;
  avisadas: LinhaPrevia[];
  foraDaLista: LinhaPrevia[];
  erro?: string;
}

async function carregarDoDia(clinicaId: string, limites: { inicio: Date; fim: Date }) {
  return prisma.agendamento.findMany({
    where: { clinicaId, inicio: { gte: limites.inicio, lt: limites.fim } },
    select: {
      id: true,
      inicio: true,
      status: true,
      confirmada: true,
      arquivada: true,
      pacienteId: true,
      confirmacaoDiaEnviadaEm: true,
      paciente: { select: { nome: true, telefone: true } },
      aluno: { select: { nomeCompleto: true } },
    },
    orderBy: { inicio: "asc" },
  });
}

type AgendamentoDoDia = Awaited<ReturnType<typeof carregarDoDia>>[number];

function linhaPrevia(a: AgendamentoDoDia): LinhaPrevia {
  return {
    agendamentoId: a.id,
    nome: a.paciente?.nome ?? a.aluno?.nomeCompleto ?? "(sem nome)",
    horario: formatarHoraConfirmacaoDia(a.inicio),
    telefone: a.paciente?.telefone ?? null,
    motivo: motivoForaConfirmacaoDia({ ...a, telefonePaciente: a.paciente?.telefone ?? null }),
  };
}

// Problemas que impedem qualquer envio (mostrados na prévia).
async function erroDeConfiguracao(clinicaId: string): Promise<string | null> {
  const canal = await canalDoConsultorio();
  if (!canal || canal.clinicaId !== clinicaId) return "canal do consultório não encontrado";
  if (!canal.ativo) return "canal do consultório inativo: as respostas não seriam recebidas";
  const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { horarioLimiteConfirmacao: true } });
  if (!clinica || !formatarHorarioLimite(clinica.horarioLimiteConfirmacao)) {
    return "horário limite de confirmação inválido nas configurações";
  }
  return null;
}

export async function previaConfirmacaoDia(
  clinicaId: string,
  dataISO: string,
  env: Record<string, string | undefined> = process.env
): Promise<PreviaConfirmacaoDia> {
  const ativa = confirmacaoDiaAtiva(env);
  const limites = limitesDoDiaSP(dataISO);
  if (!limites) return { ativa, data: dataISO, avisadas: [], foraDaLista: [], erro: "data inválida" };
  const linhas = (await carregarDoDia(clinicaId, limites)).map(linhaPrevia);
  const erro = await erroDeConfiguracao(clinicaId);
  return {
    ativa,
    data: dataISO,
    avisadas: linhas.filter((l) => !l.motivo),
    foraDaLista: linhas.filter((l) => l.motivo),
    ...(erro ? { erro } : {}),
  };
}

// ---------------------------------------------------------------------------
// Envio

export interface ResumoEnvioConfirmacaoDia {
  ativa: boolean;
  enviados: { agendamentoId: string; nome: string }[];
  falhas: { agendamentoId: string; nome: string; erro: string }[];
  erro?: string;
}

export async function enviarConfirmacaoDia(
  clinicaId: string,
  dataISO: string,
  env: Record<string, string | undefined> = process.env
): Promise<ResumoEnvioConfirmacaoDia> {
  const ativa = confirmacaoDiaAtiva(env);
  const resumo: ResumoEnvioConfirmacaoDia = { ativa, enviados: [], falhas: [] };
  if (!ativa) return { ...resumo, erro: "envio desligado (WHATSAPP_CONFIRMACAO_DIA_ATIVA)" };

  const limites = limitesDoDiaSP(dataISO);
  if (!limites) return { ...resumo, erro: "data inválida" };
  const erroConfig = await erroDeConfiguracao(clinicaId);
  if (erroConfig) return { ...resumo, erro: erroConfig };

  const registro = (await canalDoConsultorio())!;
  const canal = canalDeEnvioDaConversa(registro);
  const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { horarioLimiteConfirmacao: true } });
  const limite = formatarHorarioLimite(clinica!.horarioLimiteConfirmacao)!;
  // Modelo v2: prazo calculado por sessão no momento do envio (manhã → hoje,
  // tarde → amanhã, sessão antes disso → 2h antes). Desligado: modelo antigo.
  const v2 = modeloConfirmacaoDiaV2Ativo(env);

  // Recalcula a lista no servidor: nunca confia na prévia do navegador.
  for (const ag of await carregarDoDia(clinicaId, limites)) {
    const linha = linhaPrevia(ag);
    if (linha.motivo || !ag.paciente?.telefone || !ag.pacienteId) continue;
    const telefoneE164 = normalizarTelefoneE164(ag.paciente.telefone)!;

    // Reserva atômica (dois cliques simultâneos não enviam duas vezes). Se o
    // envio falhar, a reserva é desfeita.
    const marcadoEm = new Date();
    let reservado = false;
    let enviado = false;
    try {
      const reserva = await prisma.agendamento.updateMany({
        where: { id: ag.id, confirmacaoDiaEnviadaEm: null, confirmada: false, status: "AGENDADA", arquivada: false },
        data: { confirmacaoDiaEnviadaEm: marcadoEm },
      });
      if (reserva.count === 0) continue; // outro envio chegou antes
      reservado = true;

      const parametros = parametrosModeloConfirmacaoDia({
        primeiroNome: primeiroNome(ag.paciente.nome),
        data: formatarDataConfirmacaoDia(ag.inicio),
        hora: formatarHoraConfirmacaoDia(ag.inicio),
        limite: v2
          ? calcularPrazoConfirmacao({ envio: marcadoEm, inicioSessao: ag.inicio, horarioLimite: clinica!.horarioLimiteConfirmacao })!.texto
          : limite,
      });
      const resultado = await enviarTemplateCorpo(
        telefoneE164,
        v2 ? TEMPLATE_CONFIRMACAO_DIA_V2 : TEMPLATE_CONFIRMACAO_DIA,
        parametros,
        canal,
        payloadsBotoesConfirmacaoDia(ag.id)
      );
      if (!resultado.sucesso) {
        resumo.falhas.push({ agendamentoId: ag.id, nome: linha.nome, erro: resultado.erro ?? "falha no envio" });
        continue; // o finally desfaz a reserva
      }
      enviado = true;
      resumo.enviados.push({ agendamentoId: ag.id, nome: linha.nome });

      try {
        await gravarModeloNoHistorico({
          clinicaId,
          canalWhatsAppId: registro.id,
          pacienteId: ag.pacienteId,
          // Mesma chave em que o webhook grava a resposta (wa_id da Meta).
          telefone: resultado.waId || telefoneE164,
          texto: textoModeloConfirmacaoDia(parametros, v2),
          wamid: resultado.wamid ?? null,
          agendamentoId: ag.id,
        });
      } catch (erro) {
        // Enviado e marcado; o botão ainda casa pelo payload.
        console.error("[confirmação do dia] enviado, mas falhou ao gravar no histórico", {
          agendamentoId: ag.id,
          erro: mensagemDeErro(erro),
        });
      }
    } catch (erro) {
      console.error("[confirmação do dia] erro ao enviar", { agendamentoId: ag.id, erro: mensagemDeErro(erro) });
      if (!enviado) resumo.falhas.push({ agendamentoId: ag.id, nome: linha.nome, erro: mensagemDeErro(erro) });
    } finally {
      if (reservado && !enviado) {
        await prisma.agendamento
          .updateMany({ where: { id: ag.id, confirmacaoDiaEnviadaEm: marcadoEm }, data: { confirmacaoDiaEnviadaEm: null } })
          .catch((erro) =>
            console.error("[confirmação do dia] falha ao desfazer reserva", { agendamentoId: ag.id, erro: mensagemDeErro(erro) })
          );
      }
    }
  }
  return resumo;
}

// Conversa LEAD do canal do consultório: é onde o webhook grava as respostas.
async function gravarModeloNoHistorico(p: {
  clinicaId: string;
  canalWhatsAppId: string;
  pacienteId: string;
  telefone: string;
  texto: string;
  wamid: string | null;
  agendamentoId: string;
}) {
  const chave = { clinicaId: p.clinicaId, telefone: p.telefone, modo: "LEAD", canalWhatsAppId: p.canalWhatsAppId };
  const agora = new Date();
  let conversa = await prisma.conversaWhatsapp.findFirst({ where: chave, select: { id: true } });
  if (!conversa) {
    conversa = await prisma.conversaWhatsapp.create({
      data: { ...chave, pacienteId: p.pacienteId, janelaAbertaAte: null, ultimaMensagemEm: agora },
      select: { id: true },
    });
  } else {
    await prisma.conversaWhatsapp.update({ where: { id: conversa.id }, data: { ultimaMensagemEm: agora } });
  }
  await prisma.mensagemWhatsapp.create({
    data: {
      conversaId: conversa.id,
      direcao: "saida",
      texto: p.texto,
      tipo: TIPO_MENSAGEM_CONFIRMACAO_DIA,
      respondidaPorIa: false,
      wamid: p.wamid,
      agendamentoId: p.agendamentoId,
    },
  });
}

// ---------------------------------------------------------------------------
// Respostas (webhook)

export interface EntradaConfirmacao {
  id: string;
  texto: string;
  tipo: string; // text | button | interactive | …
  payload: string | null; // button.payload / interactive.button_reply.id
  contextoId: string | null; // context.id = wamid da mensagem respondida
}

export interface ContextoRespostaConfirmacao {
  clinicaId: string;
  conversa: { id: string; estado: string; telefone: string };
  canal: Extract<CanalWhatsAppResolvido, { tipo: "LEAD" }>;
  novas: EntradaConfirmacao[];
  agora?: Date;
}

type Tarefa = () => Promise<void>;

// O pedido de confirmação respondido (modelo do lote ou mensagem individual)
// é o último enviado para a sessão? (false = pedido de antes de uma mudança
// de horário ou de um reenvio, já substituído por um novo envio).
async function ehModeloAtual(agendamentoId: string, mensagemModeloId: string | null): Promise<boolean> {
  if (!mensagemModeloId) return true;
  const ultimo = await prisma.mensagemWhatsapp.findFirst({
    where: { agendamentoId, tipo: { in: TIPOS_PEDIDO_CONFIRMACAO } },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  return !ultimo || ultimo.id === mensagemModeloId;
}

// Decide (rápido, antes do 200) se as mensagens novas pertencem à confirmação
// do dia. Devolve a tarefa a rodar em after(), ou null se não é deste fluxo
// (o webhook segue para a IA do modo LEAD). Quando devolve tarefa, a IA do
// modo LEAD não roda para estas mensagens.
export async function planejarRespostaConfirmacaoDia(ctx: ContextoRespostaConfirmacao): Promise<Tarefa | null> {
  const agora = ctx.agora ?? new Date();
  const base = { clinicaId: ctx.clinicaId, conversa: ctx.conversa, canal: ctx.canal };

  // 1) Clique em botão (o último do lote).
  const botao = [...ctx.novas].reverse().find((m) => m.tipo === "button" || m.tipo === "interactive");
  if (botao) {
    const doPayload = lerPayloadConfirmacaoDia(botao.payload);
    const modeloRespondido = botao.contextoId
      ? await prisma.mensagemWhatsapp.findUnique({
          where: { wamid: botao.contextoId },
          select: { id: true, tipo: true, agendamentoId: true },
        })
      : null;
    const doContexto =
      modeloRespondido && TIPOS_PEDIDO_CONFIRMACAO.includes(modeloRespondido.tipo ?? "") && modeloRespondido.agendamentoId
        ? modeloRespondido.agendamentoId
        : null;
    const agendamentoId = doPayload?.agendamentoId ?? doContexto;
    const resposta = doPayload?.resposta ?? (doContexto ? respostaPeloTextoDoBotao(botao.texto) : null);
    if (agendamentoId && resposta) {
      const mensagemModeloId = modeloRespondido?.agendamentoId === agendamentoId ? modeloRespondido.id : null;
      const modeloAtual = await ehModeloAtual(agendamentoId, mensagemModeloId);
      return () => tratarRespostaConfirmacao({ ...base, agendamentoId, resposta, modeloAtual, textoRecebido: botao.texto });
    }
    if (doContexto) {
      // Botão do nosso modelo com texto inesperado: equipe decide.
      return () => notificarSemResponder({ ...base, agendamentoId: doContexto, motivo: "resposta não reconhecida", textoRecebido: botao.texto });
    }
  }

  // 2) Conversa em modo REAGENDAMENTO: a mensagem é a preferência.
  const ultima = ctx.novas[ctx.novas.length - 1];
  if (ctx.conversa.estado === ESTADO_REAGENDAMENTO && ultima) {
    return () => tratarPreferenciaReagendamento({ ...base, mensagemId: ultima.id });
  }

  // 3) Resposta digitada a uma confirmação pendente desta conversa.
  const modelo = await prisma.mensagemWhatsapp.findFirst({
    where: { conversaId: ctx.conversa.id, tipo: { in: TIPOS_PEDIDO_CONFIRMACAO }, agendamentoId: { not: null } },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    select: {
      id: true,
      agendamentoId: true,
      agendamento: {
        select: { inicio: true, status: true, arquivada: true, confirmacaoDiaEnviadaEm: true, confirmacaoDiaResposta: true },
      },
    },
  });
  const ag = modelo?.agendamento;
  if (!modelo?.agendamentoId || !ag || ag.confirmacaoDiaResposta || ag.inicio.getTime() <= agora.getTime()) {
    return null;
  }
  const textos = ctx.novas.map((m) => m.texto.trim()).filter(Boolean);
  const classes = new Set(textos.map(classificarRespostaDigitada));
  const resposta = classes.size === 1 ? [...classes][0] : null;
  const textoRecebido = textos.join("\n") || "(mensagem sem texto)";
  const agendamentoId = modelo.agendamentoId;

  if (!ag.confirmacaoDiaEnviadaEm) {
    // Horário mudou depois do envio. Só SIM/NÃO digitado vira aviso; o resto
    // segue o fluxo normal da conversa.
    if (!resposta) return null;
    return () =>
      notificarSemResponder({ ...base, agendamentoId, motivo: "o horário da sessão mudou depois do envio da confirmação", textoRecebido, resposta });
  }
  const modeloAtual = await ehModeloAtual(agendamentoId, modelo.id);
  if (resposta) {
    return () => tratarRespostaConfirmacao({ ...base, agendamentoId, resposta, modeloAtual, textoRecebido });
  }
  if (!modeloAtual || ag.status !== "AGENDADA" || ag.arquivada || textos.length === 0 || !ultima) {
    return () => notificarSemResponder({ ...base, agendamentoId, motivo: "resposta digitada não reconhecida", textoRecebido });
  }
  // Fora da lista fechada, com confirmação pendente: a IA interpreta.
  return () => interpretarRespostaDigitada({ ...base, agendamentoId, mensagemModeloId: modelo.id, mensagemId: ultima.id });
}

// Resposta digitada fora da lista fechada (ARCHITECTURE.md §10.18): espera a
// rajada, junta as mensagens desde o modelo e pergunta à IA. Só SIM/NÃO com
// confiança alta (e SIM sem outra data/horário) seguem o fluxo dos botões; o
// resto vai para a equipe, como antes.
export async function interpretarRespostaDigitada(p: {
  clinicaId: string;
  conversa: { id: string; estado: string; telefone: string };
  canal: Extract<CanalWhatsAppResolvido, { tipo: "LEAD" }>;
  agendamentoId: string;
  mensagemModeloId: string;
  mensagemId: string;
}): Promise<void> {
  try {
    await esperar(ESPERA_RAJADA_MS);
    const ultimaEntrada = await prisma.mensagemWhatsapp.findFirst({
      where: { conversaId: p.conversa.id, direcao: "entrada" },
      orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (ultimaEntrada?.id !== p.mensagemId) return; // a próxima mensagem da rajada cuida

    const ag = await carregarSessao(p.agendamentoId, p.clinicaId);
    if (!ag || ag.confirmacaoDiaResposta) return; // já respondida (ex.: botão durante a espera)
    const modelo = await prisma.mensagemWhatsapp.findUnique({
      where: { id: p.mensagemModeloId },
      select: { texto: true, criadoEm: true },
    });
    const entradas = await prisma.mensagemWhatsapp.findMany({
      where: { conversaId: p.conversa.id, direcao: "entrada", ...(modelo ? { criadoEm: { gt: modelo.criadoEm } } : {}) },
      orderBy: [{ criadoEm: "asc" }, { id: "asc" }],
      select: { texto: true },
    });
    const textos = entradas.map((e) => e.texto.trim()).filter(Boolean);
    const juntos = textos.join("\n");
    const textoRecebido = juntos || "(mensagem sem texto)";

    if (iaGeralDesligada()) {
      await notificarSemResponder({ ...p, motivo: "resposta digitada não reconhecida (IA desligada)", textoRecebido });
      return;
    }
    const saida = await classificarRespostaConfirmacao({
      textoModelo: modelo?.texto ?? "",
      data: formatarDataConfirmacaoDia(ag.inicio),
      hora: formatarHoraConfirmacaoDia(ag.inicio),
      mensagens: textos,
    });
    const decisao = decidirClassificacao(saida, juntos, ag.inicio);
    console.log("[confirmação do dia] resposta digitada interpretada", {
      conversaId: p.conversa.id,
      agendamentoId: ag.id,
      saida,
      acao: decisao.acao,
    });
    if (decisao.acao === "notificar") {
      await notificarSemResponder({ ...p, motivo: decisao.motivo, textoRecebido });
      return;
    }
    const modeloAtual = await ehModeloAtual(p.agendamentoId, p.mensagemModeloId);
    await tratarRespostaConfirmacao({ ...p, resposta: decisao.resposta, modeloAtual, textoRecebido });
  } catch (erro) {
    console.error("[confirmação do dia] falha ao interpretar resposta digitada", {
      conversaId: p.conversa.id,
      erro: mensagemDeErro(erro),
    });
  }
}

async function carregarSessao(agendamentoId: string, clinicaId: string) {
  const ag = await prisma.agendamento.findUnique({
    where: { id: agendamentoId },
    select: {
      id: true,
      clinicaId: true,
      inicio: true,
      status: true,
      arquivada: true,
      googleEventId: true,
      confirmacaoDiaEnviadaEm: true,
      confirmacaoDiaResposta: true,
      paciente: { select: { nome: true } },
    },
  });
  return ag && ag.clinicaId === clinicaId ? ag : null;
}

type Sessao = NonNullable<Awaited<ReturnType<typeof carregarSessao>>>;

function descreverSessao(ag: { inicio: Date }): string {
  return `${formatarDataConfirmacaoDia(ag.inicio)}, às ${formatarHoraConfirmacaoDia(ag.inicio)}`;
}

async function notificarEquipe(titulo: string, p: { nome: string; telefone: string; sessao: string; linhas: string[] }) {
  await enviarNotificacaoHumano(
    [`⚠️ ${titulo}`, `Nome: ${p.nome}`, `Telefone: ${p.telefone}`, `Sessão: ${p.sessao}`, ...p.linhas].join("\n")
  );
}

async function notificarSemResponder(p: {
  clinicaId: string;
  conversa: { id: string; telefone: string };
  agendamentoId: string;
  motivo: string;
  textoRecebido: string;
  resposta?: RespostaConfirmacao;
}) {
  try {
    const ag = await carregarSessao(p.agendamentoId, p.clinicaId);
    console.log("[confirmação do dia] aviso à equipe, sem resposta ao paciente", {
      conversaId: p.conversa.id,
      agendamentoId: p.agendamentoId,
      motivo: p.motivo,
    });
    await notificarEquipe("Confirmação do dia: resposta para a equipe", {
      nome: ag?.paciente?.nome ?? "não identificado",
      telefone: p.conversa.telefone,
      sessao: ag ? descreverSessao(ag) : "não encontrada",
      linhas: [`Motivo: ${p.motivo}`, ...(p.resposta ? [`Resposta: ${p.resposta === "SIM" ? "SIM" : "NÃO"}`] : []), `Mensagem: ${p.textoRecebido}`],
    });
  } catch (erro) {
    console.error("[confirmação do dia] falha ao avisar a equipe", { conversaId: p.conversa.id, erro: mensagemDeErro(erro) });
  }
}

async function gravarSaida(conversaId: string, texto: string, tipo: string, wamid: string | null, agendamentoId: string) {
  await prisma.mensagemWhatsapp.create({
    data: { conversaId, direcao: "saida", texto, tipo, respondidaPorIa: false, wamid, agendamentoId },
  });
  await prisma.conversaWhatsapp.update({ where: { id: conversaId }, data: { ultimaMensagemEm: new Date() } });
}

// Envia na ordem e para no primeiro erro (o resto ficaria fora de ordem).
async function enviarTextos(
  p: { conversa: { id: string; telefone: string }; canal: CanalWhatsAppResolvido },
  textos: string[],
  tipo: string,
  agendamentoId: string
): Promise<boolean> {
  for (const texto of textos) {
    const r = await enviarMensagemLivre(p.conversa.telefone, texto, p.canal);
    if (!r.sucesso) {
      console.error("[confirmação do dia] falha ao enviar texto", { conversaId: p.conversa.id, tipo, erro: r.erro });
      return false;
    }
    await gravarSaida(p.conversa.id, texto, tipo, r.wamid ?? null, agendamentoId);
  }
  return true;
}

export async function tratarRespostaConfirmacao(p: {
  clinicaId: string;
  conversa: { id: string; estado: string; telefone: string };
  canal: Extract<CanalWhatsAppResolvido, { tipo: "LEAD" }>;
  agendamentoId: string;
  resposta: RespostaConfirmacao;
  modeloAtual: boolean;
  textoRecebido: string;
}): Promise<void> {
  try {
    const ag = await carregarSessao(p.agendamentoId, p.clinicaId);
    if (!ag) {
      console.error("[confirmação do dia] agendamento da resposta não encontrado", { agendamentoId: p.agendamentoId });
      return;
    }
    const decisao = decidirRespostaConfirmacao(ag, p.resposta, new Date(), p.modeloAtual);
    console.log("[confirmação do dia] resposta", { conversaId: p.conversa.id, agendamentoId: ag.id, resposta: p.resposta, acao: decisao.acao });
    if (decisao.acao === "ignorar") return;
    if (decisao.acao === "notificar") {
      await notificarSemResponder({ ...p, motivo: decisao.motivo });
      return;
    }

    // Grava a resposta só uma vez (clique repetido / retry do webhook).
    const respondidoEm = new Date();
    const gravou = await prisma.agendamento.updateMany({
      where: {
        id: ag.id,
        confirmacaoDiaRespostaEm: null,
        confirmacaoDiaEnviadaEm: { not: null },
        status: "AGENDADA",
        inicio: ag.inicio, // horário não mudou desde a leitura
      },
      data: {
        confirmacaoDiaRespostaEm: respondidoEm,
        confirmacaoDiaResposta: p.resposta,
        ...(decisao.acao === "confirmar" ? { confirmada: true } : {}),
      },
    });
    if (gravou.count === 0) {
      console.log("[confirmação do dia] resposta já gravada ou sessão mudou, nada feito", { agendamentoId: ag.id });
      return;
    }

    if (decisao.acao === "confirmar") await responderSim(p, ag);
    else await iniciarReagendamento(p, ag);
  } catch (erro) {
    console.error("[confirmação do dia] falha ao tratar resposta", { conversaId: p.conversa.id, erro: mensagemDeErro(erro) });
  }
}

async function responderSim(
  p: { clinicaId: string; conversa: { id: string; telefone: string }; canal: CanalWhatsAppResolvido },
  ag: Sessao
) {
  // ✅ no título do evento do Google: mesmo caminho do botão de confirmar da
  // agenda (o worker relê `confirmada`).
  if (ag.googleEventId) {
    const clinica = await prisma.clinica.findUnique({ where: { id: p.clinicaId }, select: { googleConectado: true } });
    if (clinica?.googleConectado) await enfileirar(p.clinicaId, "CALENDAR_ATUALIZAR", { agendamentoId: ag.id });
  }
  const data = formatarDataConfirmacaoDia(ag.inicio);
  const hora = formatarHoraConfirmacaoDia(ag.inicio);
  const enviou = await enviarTextos(p, mensagensRespostaSim(data, hora), TIPO_MENSAGEM_CONFIRMACAO_DIA_SIM, ag.id);
  // Link do Meet automático (sessão online com link, trava ligada): agenda
  // para 08:00 / janela − 1h, ou envia já. Nunca lança.
  if (enviou) await agendarLinkMeetAposSim({ agendamentoId: ag.id, conversaId: p.conversa.id });
}

function iaGeralDesligada(env: Record<string, string | undefined> = process.env): boolean {
  return env.WHATSAPP_IA_ATIVA === "false";
}

async function iniciarReagendamento(
  p: { clinicaId: string; conversa: { id: string; telefone: string }; canal: CanalWhatsAppResolvido; textoRecebido: string },
  ag: Sessao
) {
  const bloqueio = iaGeralDesligada()
    ? "ia_desligada"
    : motivoBloqueioCanalLead({
        ehPacienteCadastrado: true,
        houveHumanoRecente: await consultarHumanoRecente(p.conversa.id),
        somenteTeste: false,
        ehNumeroTeste: false,
        modoReagendamento: true,
      });
  const nome = ag.paciente?.nome ?? "não identificado";
  if (bloqueio) {
    console.log("[confirmação do dia] NÃO sem resposta automática", { conversaId: p.conversa.id, motivo: bloqueio });
    await notificarEquipe("Paciente respondeu NÃO à confirmação do dia", {
      nome,
      telefone: p.conversa.telefone,
      sessao: descreverSessao(ag),
      linhas: [`Sem resposta automática: ${bloqueio === "humano_recente" ? "humano na conversa nas últimas 24h" : "IA desligada"}`],
    });
    return;
  }
  const enviou = await enviarTextos(
    p,
    [textoReagendamentoPergunta(primeiroNome(nome))],
    TIPO_MENSAGEM_REAGENDAMENTO_PERGUNTA,
    ag.id
  );
  if (!enviou) {
    await notificarEquipe("Paciente respondeu NÃO à confirmação do dia", {
      nome,
      telefone: p.conversa.telefone,
      sessao: descreverSessao(ag),
      linhas: ["Falha ao enviar a pergunta de reagendamento"],
    });
    return;
  }
  await prisma.conversaWhatsapp.update({ where: { id: p.conversa.id }, data: { estado: ESTADO_REAGENDAMENTO } });
}

// 2ª mensagem do modo REAGENDAMENTO: fala fixa final + humano.
export async function tratarPreferenciaReagendamento(p: {
  clinicaId: string;
  conversa: { id: string; telefone: string };
  canal: CanalWhatsAppResolvido;
  mensagemId: string;
}): Promise<void> {
  try {
    // Rajada: espera e só segue se esta ainda for a última mensagem de entrada.
    await esperar(ESPERA_RAJADA_MS);
    const conversa = await prisma.conversaWhatsapp.findUnique({ where: { id: p.conversa.id }, select: { estado: true } });
    if (conversa?.estado !== ESTADO_REAGENDAMENTO) return;
    const ultimaEntrada = await prisma.mensagemWhatsapp.findFirst({
      where: { conversaId: p.conversa.id, direcao: "entrada" },
      orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (ultimaEntrada?.id !== p.mensagemId) return;

    if (iaGeralDesligada()) {
      console.log("[reagendamento] IA desligada, nada enviado", { conversaId: p.conversa.id });
      return;
    }
    const bloqueio = motivoBloqueioCanalLead({
      ehPacienteCadastrado: true,
      houveHumanoRecente: await consultarHumanoRecente(p.conversa.id),
      somenteTeste: false,
      ehNumeroTeste: false,
      modoReagendamento: true,
    });
    if (bloqueio) {
      console.log("[reagendamento] sem resposta", { conversaId: p.conversa.id, motivo: bloqueio });
      return;
    }

    const pergunta = await prisma.mensagemWhatsapp.findFirst({
      where: { conversaId: p.conversa.id, tipo: TIPO_MENSAGEM_REAGENDAMENTO_PERGUNTA },
      orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
      select: { criadoEm: true, agendamentoId: true },
    });
    const entradas = await prisma.mensagemWhatsapp.findMany({
      where: { conversaId: p.conversa.id, direcao: "entrada", ...(pergunta ? { criadoEm: { gt: pergunta.criadoEm } } : {}) },
      orderBy: [{ criadoEm: "asc" }, { id: "asc" }],
      select: { texto: true },
    });
    const textos = entradas.map((e) => e.texto);
    const preferencia = await resumirPreferenciaReagendamento(textos);

    // Uma execução só passa daqui (mensagens concorrentes).
    const transicao = await prisma.conversaWhatsapp.updateMany({
      where: { id: p.conversa.id, estado: ESTADO_REAGENDAMENTO },
      data: { estado: ESTADO_AGUARDANDO_HUMANO },
    });
    if (transicao.count === 0) return;

    const ag = pergunta?.agendamentoId ? await carregarSessao(pergunta.agendamentoId, p.clinicaId) : null;
    if (preferencia && ag) {
      await enviarTextos(p, [TEXTO_REAGENDAMENTO_FINAL], TIPO_MENSAGEM_REAGENDAMENTO_FINAL, ag.id);
    }
    const mensagem = textos.map((t) => t.trim()).filter(Boolean).join(" / ") || "(sem texto)";
    await notificarEquipe("Reagendamento pedido pela confirmação do dia", {
      nome: ag?.paciente?.nome ?? "não identificado",
      telefone: p.conversa.telefone,
      sessao: ag ? descreverSessao(ag) : "não encontrada",
      linhas: preferencia
        ? [`Preferência: ${preferencia}`, `Mensagem: ${mensagem}`]
        : ["Preferência: não identificada (paciente sem resposta automática)", `Mensagem: ${mensagem}`],
    });
  } catch (erro) {
    console.error("[reagendamento] falha", { conversaId: p.conversa.id, erro: mensagemDeErro(erro) });
  }
}
