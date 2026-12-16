import { prisma } from "@/lib/prisma";
import { primeiroNome } from "@/lib/templatesMensagem";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { canalDeEnvioDaConversa } from "@/lib/whatsapp/canal";
import { enviarMensagemLivre, enviarTemplateCorpoBotaoUrl } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import { TIPO_MENSAGEM_LINK_MEET_DIA, formatarHoraConfirmacaoDia } from "@/lib/whatsapp/confirmacaoDia";
import { limitesDoDiaSP } from "@/lib/whatsapp/confirmacaoDiaEnvio";
import {
  conversaJanelaAberta,
  modeloLinkSessaoDiaAtivo,
  modeloLinkSessaoDiaV2Ativo,
  motivoPularLinksDia,
  planejarEnvioLinksDia,
  type PlanoLinksDia,
} from "@/lib/whatsapp/linksDia";

// Enviar links do dia em lote (ARCHITECTURE.md §10.19), rota
// /api/whatsapp/links-dia. Sai pelo canal do consultório: texto livre com a
// janela aberta, modelo link_sessao_dia com ela fechada. Grava
// linkMeetEnviadoEm (o envio automático das 8h e o antigo das 9h passam a
// pular a sessão). A lista é sempre recalculada no servidor. Nunca lança por
// sessão: erro de uma vai para `falhas` e o lote segue.

type Env = Record<string, string | undefined>;

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

async function canalDoConsultorio() {
  return prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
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
      linkMeet: true,
      linkMeetEnviadoEm: true,
      numeroSessao: true,
      totalPacote: true,
      tipoSessao: { select: { ehOnline: true, ehAtendimentoUnico: true } },
      paciente: { select: { nome: true, telefone: true, tipoSessao: { select: { ehOnline: true } } } },
      aluno: { select: { nomeCompleto: true } },
    },
    orderBy: { inicio: "asc" },
  });
}

type SessaoDoDia = Awaited<ReturnType<typeof carregarDoDia>>[number];
type ConversaAberta = { id: string; telefone: string; janelaAbertaAte: Date | null; modo: string };

function nomeDaSessao(s: SessaoDoDia): string {
  return s.paciente?.nome ?? s.aluno?.nomeCompleto ?? "(sem nome)";
}

// Seleção + via de envio de uma sessão. Sem motivo → plano livre/modelo.
function avaliar(
  s: SessaoDoDia,
  ctx: { agora: Date; modeloAtivo: boolean; modeloV2Ativo?: boolean; templateMeet: string; conversas: ConversaAberta[] }
): { plano: PlanoLinksDia; conversa: ConversaAberta | null } {
  const motivo = motivoPularLinksDia(
    {
      ...s,
      telefonePaciente: s.paciente?.telefone ?? null,
      tipoSessaoPaciente: s.paciente?.tipoSessao ?? null,
    },
    ctx.agora
  );
  if (motivo || !s.paciente?.telefone || !s.linkMeet) return { plano: { via: "pular", motivo: motivo ?? "sem link do Meet" }, conversa: null };
  const conversa = conversaJanelaAberta(s.paciente.telefone, ctx.conversas, ctx.agora);
  const plano = planejarEnvioLinksDia({
    janelaAbertaAte: conversa?.janelaAbertaAte ?? null,
    agora: ctx.agora,
    modeloAtivo: ctx.modeloAtivo,
    modeloV2Ativo: ctx.modeloV2Ativo,
    templateMeet: ctx.templateMeet,
    dados: {
      nomePaciente: s.paciente.nome,
      primeiroNome: primeiroNome(s.paciente.nome),
      inicio: s.inicio,
      linkMeet: s.linkMeet,
      numeroSessao: s.numeroSessao,
      totalPacote: s.totalPacote,
      ehAtendimentoUnico: s.tipoSessao?.ehAtendimentoUnico ?? false,
    },
  });
  return { plano, conversa };
}

interface Contexto {
  erro?: string;
  limites?: { inicio: Date; fim: Date };
  canal?: NonNullable<Awaited<ReturnType<typeof canalDoConsultorio>>>;
  templateMeet: string;
  conversas: ConversaAberta[];
}

async function carregarContexto(clinicaId: string, dataISO: string, agora: Date): Promise<Contexto> {
  const vazio = { templateMeet: "", conversas: [] };
  const limites = limitesDoDiaSP(dataISO);
  if (!limites) return { ...vazio, erro: "data inválida" };
  const canal = await canalDoConsultorio();
  if (!canal || canal.clinicaId !== clinicaId) return { ...vazio, limites, erro: "canal do consultório não encontrado" };
  const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { templateMeet: true } });
  if (!clinica) return { ...vazio, limites, erro: "clínica não encontrada" };
  // Janelas abertas no canal do consultório, qualquer modo: mesma busca do
  // aviso de 30 min (lembrete30minEnvio.ts).
  const conversas = await prisma.conversaWhatsapp.findMany({
    where: { clinicaId, canalWhatsAppId: canal.id, janelaAbertaAte: { gt: agora } },
    select: { id: true, telefone: true, janelaAbertaAte: true, modo: true },
  });
  return { limites, canal, templateMeet: clinica.templateMeet, conversas };
}

// ---------------------------------------------------------------------------
// Prévia

export interface LinhaLinksDia {
  agendamentoId: string;
  nome: string;
  horario: string; // "14h30"
  telefone: string | null;
}

export interface PreviaLinksDia {
  data: string;
  modeloAtivo: boolean;
  enviar: (LinhaLinksDia & { via: "livre" | "modelo" })[];
  pulados: (LinhaLinksDia & { motivo: string })[];
  erro?: string;
}

function linha(s: SessaoDoDia): LinhaLinksDia {
  return {
    agendamentoId: s.id,
    nome: nomeDaSessao(s),
    horario: formatarHoraConfirmacaoDia(s.inicio),
    telefone: s.paciente?.telefone ?? null,
  };
}

export async function previaLinksDia(
  clinicaId: string,
  dataISO: string,
  agora: Date = new Date(),
  env: Env = process.env
): Promise<PreviaLinksDia> {
  const modeloAtivo = modeloLinkSessaoDiaAtivo(env);
  const modeloV2Ativo = modeloLinkSessaoDiaV2Ativo(env);
  const previa: PreviaLinksDia = { data: dataISO, modeloAtivo, enviar: [], pulados: [] };
  const ctx = await carregarContexto(clinicaId, dataISO, agora);
  if (!ctx.limites) return { ...previa, erro: ctx.erro };
  for (const s of await carregarDoDia(clinicaId, ctx.limites)) {
    const { plano } = avaliar(s, { agora, modeloAtivo, modeloV2Ativo, templateMeet: ctx.templateMeet, conversas: ctx.conversas });
    if (plano.via === "pular") previa.pulados.push({ ...linha(s), motivo: plano.motivo });
    else previa.enviar.push({ ...linha(s), via: plano.via });
  }
  return ctx.erro ? { ...previa, erro: ctx.erro } : previa;
}

// ---------------------------------------------------------------------------
// Envio

export interface ResumoLinksDia {
  enviados: { agendamentoId: string; nome: string; via: "livre" | "modelo" }[];
  falhas: { agendamentoId: string; nome: string; erro: string }[];
  pulados: { agendamentoId: string; nome: string; motivo: string }[];
  erro?: string;
}

export async function enviarLinksDia(
  clinicaId: string,
  dataISO: string,
  agora: Date = new Date(),
  env: Env = process.env
): Promise<ResumoLinksDia> {
  const resumo: ResumoLinksDia = { enviados: [], falhas: [], pulados: [] };
  const modeloAtivo = modeloLinkSessaoDiaAtivo(env);
  const modeloV2Ativo = modeloLinkSessaoDiaV2Ativo(env);
  const ctx = await carregarContexto(clinicaId, dataISO, agora);
  if (ctx.erro || !ctx.limites || !ctx.canal) return { ...resumo, erro: ctx.erro ?? "erro de configuração" };
  const registro = ctx.canal;
  const canal = canalDeEnvioDaConversa(registro);

  for (const s of await carregarDoDia(clinicaId, ctx.limites)) {
    const nome = nomeDaSessao(s);
    const { plano, conversa } = avaliar(s, { agora, modeloAtivo, modeloV2Ativo, templateMeet: ctx.templateMeet, conversas: ctx.conversas });
    if (plano.via === "pular") {
      resumo.pulados.push({ agendamentoId: s.id, nome, motivo: plano.motivo });
      continue;
    }
    const telefoneE164 = normalizarTelefoneE164(s.paciente!.telefone!)!;

    // Reserva atômica antes de enviar: dois cliques (ou o envio automático
    // das 8h ao mesmo tempo) não mandam o link duas vezes. Erro → desfaz.
    const marcadoEm = new Date();
    let reservado = false;
    let enviado = false;
    try {
      const reserva = await prisma.agendamento.updateMany({
        where: {
          id: s.id,
          linkMeetEnviadoEm: null,
          status: "AGENDADA",
          arquivada: false,
          confirmada: true,
          inicio: s.inicio,
        },
        data: { linkMeetEnviadoEm: marcadoEm },
      });
      if (reserva.count === 0) {
        resumo.pulados.push({ agendamentoId: s.id, nome, motivo: "já recebeu o link (outro envio chegou antes) ou a sessão mudou" });
        continue;
      }
      reservado = true;

      const resultado =
        plano.via === "livre"
          ? await enviarMensagemLivre(telefoneE164, plano.texto, canal)
          : await enviarTemplateCorpoBotaoUrl(telefoneE164, plano.template, plano.parametros, plano.sufixoBotaoUrl, canal);
      if (!resultado.sucesso) {
        resumo.falhas.push({ agendamentoId: s.id, nome, erro: resultado.erro ?? "falha no envio" });
        continue; // o finally desfaz a reserva
      }
      enviado = true;
      resumo.enviados.push({ agendamentoId: s.id, nome, via: plano.via });

      try {
        await gravarNoHistorico({
          clinicaId,
          canalWhatsAppId: registro.id,
          pacienteId: s.pacienteId!,
          telefones: [conversa?.modo === "LEAD" ? conversa.telefone : null, resultado.waId ?? null, telefoneE164],
          texto: plano.texto,
          wamid: resultado.wamid ?? null,
          agendamentoId: s.id,
        });
      } catch (erro) {
        // Enviado e marcado; só o histórico ficou sem a mensagem.
        console.error("[links do dia] enviado, mas falhou ao gravar no histórico", { agendamentoId: s.id, erro: mensagemDeErro(erro) });
      }
    } catch (erro) {
      console.error("[links do dia] erro ao enviar", { agendamentoId: s.id, erro: mensagemDeErro(erro) });
      if (!enviado) resumo.falhas.push({ agendamentoId: s.id, nome, erro: mensagemDeErro(erro) });
    } finally {
      if (reservado && !enviado) {
        await prisma.agendamento
          .updateMany({ where: { id: s.id, linkMeetEnviadoEm: marcadoEm }, data: { linkMeetEnviadoEm: null } })
          .catch((erro) => console.error("[links do dia] falha ao desfazer reserva", { agendamentoId: s.id, erro: mensagemDeErro(erro) }));
      }
    }
  }
  return resumo;
}

// Conversa LEAD do canal do consultório (onde o webhook grava as respostas):
// a da janela aberta, senão a do wa_id devolvido pela Meta ou do telefone
// E.164; não existindo, cria com o wa_id.
async function gravarNoHistorico(p: {
  clinicaId: string;
  canalWhatsAppId: string;
  pacienteId: string;
  telefones: (string | null)[];
  texto: string;
  wamid: string | null;
  agendamentoId: string;
}) {
  const telefones = [...new Set(p.telefones.filter((t): t is string => !!t))];
  const base = { clinicaId: p.clinicaId, modo: "LEAD", canalWhatsAppId: p.canalWhatsAppId };
  const agora = new Date();
  let conversa: { id: string } | null = null;
  for (const telefone of telefones) {
    conversa = await prisma.conversaWhatsapp.findFirst({ where: { ...base, telefone }, select: { id: true } });
    if (conversa) break;
  }
  if (!conversa) {
    conversa = await prisma.conversaWhatsapp.create({
      data: { ...base, telefone: telefones[0], pacienteId: p.pacienteId, janelaAbertaAte: null, ultimaMensagemEm: agora },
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
      tipo: TIPO_MENSAGEM_LINK_MEET_DIA,
      respondidaPorIa: false,
      wamid: p.wamid,
      agendamentoId: p.agendamentoId,
    },
  });
}
