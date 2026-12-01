import { prisma } from "@/lib/prisma";
import { canalDeEnvioDaConversa } from "@/lib/whatsapp/canal";
import { enviarMensagemLivre } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO, modalidadeSessao } from "@/lib/whatsapp/lembrete30min";
import { enviarNotificacaoHumano } from "@/lib/ia/responderWhatsapp";
import {
  TIPOS_PEDIDO_CONFIRMACAO,
  TIPO_MENSAGEM_LINK_MEET_DIA,
  formatarDataConfirmacaoDia,
  formatarHoraConfirmacaoDia,
} from "@/lib/whatsapp/confirmacaoDia";
import {
  calcularEnvioLinkMeet,
  janelaAberta,
  linkMeetAutoAtivo,
  montarTextoLinkMeetDia,
  motivoNaoEnviarLinkMeet,
  type PlanoEnvioLinkMeet,
} from "@/lib/whatsapp/linkMeetAuto";

// Link do Meet automático depois do SIM da confirmação do dia (ARCHITECTURE.md
// §10.18). Agendado em responderSim (confirmacaoDiaEnvio.ts) e enviado pelo
// cron /api/cron/whatsapp-lembrete-30min (ou na hora, quando não cabe em
// nenhum horário). Sai pelo canal do consultório, na mesma conversa LEAD da
// confirmação, em texto livre. Nunca lança.

type Env = Record<string, string | undefined>;

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

const selecaoSessao = {
  id: true,
  clinicaId: true,
  inicio: true,
  status: true,
  arquivada: true,
  confirmada: true,
  linkMeet: true,
  numeroSessao: true,
  totalPacote: true,
  linkMeetEnvioPrevistoEm: true,
  linkMeetEnviadoEm: true,
  tipoSessao: { select: { ehOnline: true, ehAtendimentoUnico: true } },
  paciente: { select: { nome: true, tipoSessao: { select: { ehOnline: true } } } },
  clinica: { select: { templateMeet: true } },
} as const;

async function carregarSessaoLink(agendamentoId: string) {
  return prisma.agendamento.findUnique({ where: { id: agendamentoId }, select: selecaoSessao });
}

// Conversa da confirmação: a do último pedido (modelo do lote ou mensagem
// individual) enviado para a sessão.
async function conversaDaConfirmacao(agendamentoId: string) {
  const modelo = await prisma.mensagemWhatsapp.findFirst({
    where: { agendamentoId, tipo: { in: TIPOS_PEDIDO_CONFIRMACAO } },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    select: { conversa: { select: { id: true, telefone: true, janelaAbertaAte: true, canalWhatsAppId: true } } },
  });
  return modelo?.conversa ?? null;
}

async function avisarEquipe(titulo: string, s: { nome: string; telefone: string; inicio: Date }, linhas: string[] = []) {
  try {
    await enviarNotificacaoHumano(
      [
        `⚠️ ${titulo}`,
        `Nome: ${s.nome}`,
        `Telefone: ${s.telefone}`,
        `Sessão: ${formatarDataConfirmacaoDia(s.inicio)}, às ${formatarHoraConfirmacaoDia(s.inicio)}`,
        ...linhas,
      ].join("\n")
    );
  } catch (erro) {
    console.error("[link meet auto] falha ao avisar a equipe", { erro: mensagemDeErro(erro) });
  }
}

// ---------------------------------------------------------------------------
// Agendamento (no SIM)

export type ResultadoAgendamentoLink =
  | { acao: "nada"; motivo: string }
  | { acao: "agendado"; plano: PlanoEnvioLinkMeet }
  | { acao: "enviado_agora" | "falha_agora"; motivo?: string };

// Chamado depois das 3 mensagens do SIM. Online + linkMeet + trava ligada →
// grava linkMeetEnvioPrevistoEm; se não couber em 08:00 nem em janela − 1h,
// envia já.
export async function agendarLinkMeetAposSim(p: {
  agendamentoId: string;
  conversaId: string;
  agora?: Date;
  env?: Env;
}): Promise<ResultadoAgendamentoLink> {
  const env = p.env ?? process.env;
  try {
    if (!linkMeetAutoAtivo(env)) return { acao: "nada", motivo: "trava desligada" };
    const s = await carregarSessaoLink(p.agendamentoId);
    if (!s) return { acao: "nada", motivo: "sessão não encontrada" };
    if (modalidadeSessao(s.tipoSessao, s.paciente?.tipoSessao) !== "ONLINE") return { acao: "nada", motivo: "não é online" };
    if (!s.linkMeet) return { acao: "nada", motivo: "sem linkMeet" };
    if (s.linkMeetEnviadoEm || s.linkMeetEnvioPrevistoEm) return { acao: "nada", motivo: "já agendado ou enviado" };

    const conversa = await prisma.conversaWhatsapp.findUnique({
      where: { id: p.conversaId },
      select: { janelaAbertaAte: true },
    });
    const agora = p.agora ?? new Date();
    const plano = calcularEnvioLinkMeet({ agora, inicio: s.inicio, janelaAbertaAte: conversa?.janelaAbertaAte ?? null });
    const previsto = plano.quando === "agora" ? agora : plano.em;

    const gravou = await prisma.agendamento.updateMany({
      where: {
        id: s.id,
        linkMeetEnvioPrevistoEm: null,
        linkMeetEnviadoEm: null,
        status: "AGENDADA",
        confirmada: true,
        inicio: s.inicio,
      },
      data: { linkMeetEnvioPrevistoEm: previsto },
    });
    if (gravou.count === 0) return { acao: "nada", motivo: "sessão mudou ou já agendada" };
    console.log("[link meet auto] agendado", { agendamentoId: s.id, quando: plano.quando, previsto: previsto.toISOString() });

    if (plano.quando === "agendado") return { acao: "agendado", plano };
    const r = await enviarLinkMeetDaSessao(s.id, agora);
    return r.resultado === "enviado" ? { acao: "enviado_agora" } : { acao: "falha_agora", motivo: r.motivo };
  } catch (erro) {
    console.error("[link meet auto] falha ao agendar", { agendamentoId: p.agendamentoId, erro: mensagemDeErro(erro) });
    return { acao: "nada", motivo: mensagemDeErro(erro) };
  }
}

// ---------------------------------------------------------------------------
// Envio (cron ou imediato)

export type ResultadoEnvioLink =
  | { resultado: "enviado" }
  | { resultado: "pulado"; motivo: string }
  | { resultado: "falha"; motivo: string };

// Libera o previsto (não tenta de novo a cada 5 min). Só se ainda for o
// mesmo previsto e nada foi enviado.
async function liberarPrevisto(agendamentoId: string, previsto: Date) {
  await prisma.agendamento.updateMany({
    where: { id: agendamentoId, linkMeetEnvioPrevistoEm: previsto, linkMeetEnviadoEm: null },
    data: { linkMeetEnvioPrevistoEm: null },
  });
}

export async function enviarLinkMeetDaSessao(agendamentoId: string, agora: Date = new Date()): Promise<ResultadoEnvioLink> {
  const s = await carregarSessaoLink(agendamentoId);
  if (!s) return { resultado: "pulado", motivo: "sessão não encontrada" };
  const previsto = s.linkMeetEnvioPrevistoEm;

  const motivo = motivoNaoEnviarLinkMeet(s, agora);
  if (motivo) {
    if (previsto && !s.linkMeetEnviadoEm) await liberarPrevisto(s.id, previsto);
    console.log("[link meet auto] não enviado", { agendamentoId: s.id, motivo });
    return { resultado: "pulado", motivo };
  }
  const prev = previsto!;
  const nome = s.paciente?.nome ?? "não identificado";

  const registro = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
  const conversa = await conversaDaConfirmacao(s.id);
  if (!registro || registro.clinicaId !== s.clinicaId || !conversa || conversa.canalWhatsAppId !== registro.id) {
    await liberarPrevisto(s.id, prev);
    console.error("[link meet auto] conversa da confirmação ou canal não encontrado", { agendamentoId: s.id });
    return { resultado: "falha", motivo: "conversa da confirmação não encontrada" };
  }
  if (!janelaAberta(conversa.janelaAbertaAte, agora)) {
    await liberarPrevisto(s.id, prev);
    await avisarEquipe("Link do Meet não enviado: janela fechada", { nome, telefone: conversa.telefone, inicio: s.inicio }, [
      "Mande o link pelo número da agenda ou por modelo.",
    ]);
    return { resultado: "falha", motivo: "janela fechada" };
  }

  // Reserva atômica: duas execuções sobrepostas não mandam o link duas vezes.
  const marcadoEm = new Date();
  const reserva = await prisma.agendamento.updateMany({
    where: {
      id: s.id,
      linkMeetEnviadoEm: null,
      linkMeetEnvioPrevistoEm: prev,
      status: "AGENDADA",
      arquivada: false,
      confirmada: true,
      inicio: s.inicio,
    },
    data: { linkMeetEnviadoEm: marcadoEm },
  });
  if (reserva.count === 0) return { resultado: "pulado", motivo: "outra execução chegou antes ou a sessão mudou" };

  const texto = montarTextoLinkMeetDia(s.clinica.templateMeet, {
    nomePaciente: nome,
    inicio: s.inicio,
    linkMeet: s.linkMeet!,
    numeroSessao: s.numeroSessao,
    totalPacote: s.totalPacote,
    ehAtendimentoUnico: s.tipoSessao?.ehAtendimentoUnico ?? false,
  });
  let enviado = false;
  try {
    const r = await enviarMensagemLivre(conversa.telefone, texto, canalDeEnvioDaConversa(registro));
    if (!r.sucesso) {
      await avisarEquipe("Link do Meet não enviado: falha no envio", { nome, telefone: conversa.telefone, inicio: s.inicio }, [
        `Erro: ${r.erro ?? "falha no envio"}`,
      ]);
      return { resultado: "falha", motivo: r.erro ?? "falha no envio" };
    }
    enviado = true;
    try {
      await prisma.mensagemWhatsapp.create({
        data: {
          conversaId: conversa.id,
          direcao: "saida",
          texto,
          tipo: TIPO_MENSAGEM_LINK_MEET_DIA,
          respondidaPorIa: false,
          wamid: r.wamid ?? null,
          agendamentoId: s.id,
        },
      });
      await prisma.conversaWhatsapp.update({ where: { id: conversa.id }, data: { ultimaMensagemEm: new Date() } });
    } catch (erro) {
      console.error("[link meet auto] enviado, mas falhou ao gravar no histórico", { agendamentoId: s.id, erro: mensagemDeErro(erro) });
    }
    console.log("[link meet auto] enviado", { agendamentoId: s.id });
    return { resultado: "enviado" };
  } catch (erro) {
    console.error("[link meet auto] erro ao enviar", { agendamentoId: s.id, erro: mensagemDeErro(erro) });
    return { resultado: "falha", motivo: mensagemDeErro(erro) };
  } finally {
    if (!enviado) {
      // Desfaz a reserva e libera o previsto: o fluxo antigo (número da
      // agenda, 9h) volta a poder cobrir a sessão.
      await prisma.agendamento
        .updateMany({
          where: { id: s.id, linkMeetEnviadoEm: marcadoEm },
          data: { linkMeetEnviadoEm: null, linkMeetEnvioPrevistoEm: null },
        })
        .catch((erro) => console.error("[link meet auto] falha ao desfazer reserva", { agendamentoId: s.id, erro: mensagemDeErro(erro) }));
    }
  }
}

export interface ResumoLinksMeet {
  ativo: boolean;
  avaliados: number;
  enviados: number;
  pulados: { agendamentoId: string; motivo: string }[];
  falhas: { agendamentoId: string; erro: string }[];
}

// Chamado pelo cron a cada 5 min: envios previstos já vencidos.
export async function processarLinksMeet(agora: Date = new Date(), env: Env = process.env): Promise<ResumoLinksMeet> {
  const resumo: ResumoLinksMeet = { ativo: linkMeetAutoAtivo(env), avaliados: 0, enviados: 0, pulados: [], falhas: [] };
  if (!resumo.ativo) return resumo;
  const vencidos = await prisma.agendamento.findMany({
    where: { linkMeetEnvioPrevistoEm: { lte: agora }, linkMeetEnviadoEm: null },
    select: { id: true },
    orderBy: { linkMeetEnvioPrevistoEm: "asc" },
  });
  resumo.avaliados = vencidos.length;
  for (const { id } of vencidos) {
    try {
      const r = await enviarLinkMeetDaSessao(id, agora);
      if (r.resultado === "enviado") resumo.enviados++;
      else if (r.resultado === "pulado") resumo.pulados.push({ agendamentoId: id, motivo: r.motivo });
      else resumo.falhas.push({ agendamentoId: id, erro: r.motivo });
    } catch (erro) {
      console.error("[link meet auto] erro ao processar", { agendamentoId: id, erro: mensagemDeErro(erro) });
      resumo.falhas.push({ agendamentoId: id, erro: mensagemDeErro(erro) });
    }
  }
  return resumo;
}
