import { prisma } from "@/lib/prisma";
import { formatarHoraSP } from "@/lib/timezone";
import { primeiroNome } from "@/lib/templatesMensagem";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { canalDeEnvioDaConversa, parseNumerosTeste } from "@/lib/whatsapp/canal";
import { enviarMensagemLivre, enviarTemplateCorpo, enviarTemplateCorpoBotaoUrl } from "@/lib/whatsapp/enviarMensagem";
import {
  PHONE_NUMBER_ID_CONSULTORIO,
  TIPO_MENSAGEM_LEMBRETE_30MIN,
  destinatarioPermitidoLembrete30min,
  flagsLembrete30min,
  janelaDoTelefone,
  janelaLembrete30min,
  modalidadeSessao,
  modeloLinkLembrete30minAtivo,
  modelosV2Lembrete30min,
  motivoInelegivelLembrete30min,
  planejarEnvioLembrete30min,
} from "@/lib/whatsapp/lembrete30min";

// Orquestração do aviso de 30 minutos (ARCHITECTURE.md §10.16), chamada pelo
// cron GET /api/cron/whatsapp-lembrete-30min. Nunca lança: erro de um
// agendamento vai para `falhas` e o lote segue.

const JANELA_24H_MS = 24 * 60 * 60 * 1000;

type Pulado = { agendamentoId: string; motivo: string };
type Falha = { agendamentoId: string; erro: string };

export interface ResumoLembrete30min {
  ativo: boolean;
  somenteTeste: boolean;
  avaliados: number;
  enviados: number;
  enviadosLivre: number;
  enviadosTemplate: number;
  pulados: Pulado[];
  falhas: Falha[];
  erro?: string;
}

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

export async function processarLembretes30min(
  agora: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<ResumoLembrete30min> {
  const { ativo, somenteTeste } = flagsLembrete30min(env);
  const modeloLinkAtivo = modeloLinkLembrete30minAtivo(env);
  const modelosV2 = modelosV2Lembrete30min(env);
  const resumo: ResumoLembrete30min = {
    ativo,
    somenteTeste,
    avaliados: 0,
    enviados: 0,
    enviadosLivre: 0,
    enviadosTemplate: 0,
    pulados: [],
    falhas: [],
  };
  if (!ativo) return resumo;

  // Sempre pelo canal do consultório. Independe de `ativo` do canal (que liga
  // o webhook, §10.15): com o canal inativo, a resposta do paciente não é
  // gravada, nenhuma janela é vista como aberta e todo aviso sai por modelo.
  const registro = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
  if (!registro) {
    console.error("[lembrete 30min] CanalWhatsApp do consultório não encontrado", {
      phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO,
    });
    return { ...resumo, erro: "canal do consultório não encontrado" };
  }
  const canal = canalDeEnvioDaConversa(registro);
  const { inicio, fim } = janelaLembrete30min(agora);

  const candidatos = await prisma.agendamento.findMany({
    where: {
      clinicaId: registro.clinicaId,
      inicio: { gte: inicio, lte: fim },
      status: "AGENDADA",
      confirmada: true,
      arquivada: false,
      lembrete30EnviadoEm: null,
      pacienteId: { not: null }, // exclui reunião de mentoria
      paciente: { telefone: { not: null } },
    },
    select: {
      id: true,
      inicio: true,
      status: true,
      confirmada: true,
      arquivada: true,
      pacienteId: true,
      lembrete30EnviadoEm: true,
      linkMeet: true,
      tipoSessao: { select: { ehOnline: true } },
      paciente: {
        select: { nome: true, telefone: true, tipoSessao: { select: { ehOnline: true } } },
      },
    },
    orderBy: { inicio: "asc" },
  });
  resumo.avaliados = candidatos.length;
  if (candidatos.length === 0) return resumo;

  // Janelas abertas no canal do consultório (qualquer modo): o paciente
  // escreve para esse número numa conversa LEAD (o webhook trata todo canal
  // CanalWhatsApp como LEAD, §10.13).
  const conversasAbertas = await prisma.conversaWhatsapp.findMany({
    where: { clinicaId: registro.clinicaId, canalWhatsAppId: registro.id, janelaAbertaAte: { gt: agora } },
    select: { telefone: true, janelaAbertaAte: true },
  });
  const numerosTeste = parseNumerosTeste(env.WHATSAPP_LEAD_TESTE_NUMEROS);

  for (const ag of candidatos) {
    const paciente = ag.paciente;
    const motivo = motivoInelegivelLembrete30min(
      { ...ag, telefonePaciente: paciente?.telefone ?? null },
      agora
    );
    if (motivo || !paciente?.telefone || !ag.pacienteId) {
      resumo.pulados.push({ agendamentoId: ag.id, motivo: motivo ?? "sem_paciente" });
      continue;
    }
    const telefoneE164 = normalizarTelefoneE164(paciente.telefone)!;

    const modalidade = modalidadeSessao(ag.tipoSessao, paciente.tipoSessao);
    if (!modalidade) {
      resumo.pulados.push({ agendamentoId: ag.id, motivo: "modalidade_indefinida" });
      continue;
    }
    if (!destinatarioPermitidoLembrete30min(telefoneE164, somenteTeste, numerosTeste)) {
      resumo.pulados.push({ agendamentoId: ag.id, motivo: "somente_teste" });
      continue;
    }

    // Reserva atômica antes de enviar: duas execuções sobrepostas (ex.:
    // disparo manual do workflow) não mandam o aviso duas vezes. Se o envio
    // falhar, a reserva é desfeita.
    const marcadoEm = new Date();
    let reservado = false;
    let enviado = false;
    try {
      const reserva = await prisma.agendamento.updateMany({
        where: { id: ag.id, lembrete30EnviadoEm: null },
        data: { lembrete30EnviadoEm: marcadoEm },
      });
      if (reserva.count === 0) {
        resumo.pulados.push({ agendamentoId: ag.id, motivo: "ja_enviado" });
        continue;
      }
      reservado = true;

      const janelaAbertaAte = janelaDoTelefone(telefoneE164, conversasAbertas);
      const plano = planejarEnvioLembrete30min({
        modalidade,
        primeiroNome: primeiroNome(paciente.nome),
        hora: formatarHoraSP(ag.inicio),
        janelaAbertaAte,
        agora,
        linkMeet: ag.linkMeet,
        modeloLinkAtivo,
        modelosV2,
      });

      const resultado =
        plano.tipo === "livre"
          ? await enviarMensagemLivre(telefoneE164, plano.texto, canal)
          : plano.sufixoBotaoUrl
            ? await enviarTemplateCorpoBotaoUrl(
                telefoneE164,
                plano.nomeTemplate,
                plano.parametros,
                plano.sufixoBotaoUrl,
                canal
              )
            : await enviarTemplateCorpo(telefoneE164, plano.nomeTemplate, plano.parametros, canal);

      if (!resultado.sucesso) {
        // O erro já foi logado por postarMensagem (telefone + erro da Meta,
        // nunca o token).
        resumo.falhas.push({ agendamentoId: ag.id, erro: resultado.erro ?? "falha no envio" });
        continue; // o finally desfaz a reserva
      }
      enviado = true;
      resumo.enviados++;
      if (plano.tipo === "livre") resumo.enviadosLivre++;
      else resumo.enviadosTemplate++;

      try {
        await gravarNoHistorico({
          clinicaId: registro.clinicaId,
          canalWhatsAppId: registro.id,
          pacienteId: ag.pacienteId,
          telefoneE164,
          texto: plano.texto,
          wamid: resultado.wamid ?? null,
          janelaAbertaAte,
          agora,
        });
      } catch (erro) {
        // Enviado e marcado; só o histórico ficou sem a mensagem.
        console.error("[lembrete 30min] enviado, mas falhou ao gravar no histórico", {
          agendamentoId: ag.id,
          wamid: resultado.wamid,
          erro: mensagemDeErro(erro),
        });
      }
    } catch (erro) {
      console.error("[lembrete 30min] erro ao processar agendamento", {
        agendamentoId: ag.id,
        erro: mensagemDeErro(erro),
      });
      if (!enviado) resumo.falhas.push({ agendamentoId: ag.id, erro: mensagemDeErro(erro) });
    } finally {
      if (reservado && !enviado) await desfazerReserva(ag.id, marcadoEm);
    }
  }

  return resumo;
}

async function desfazerReserva(agendamentoId: string, marcadoEm: Date) {
  try {
    await prisma.agendamento.updateMany({
      where: { id: agendamentoId, lembrete30EnviadoEm: marcadoEm },
      data: { lembrete30EnviadoEm: null },
    });
  } catch (erro) {
    console.error("[lembrete 30min] falha ao desfazer reserva", { agendamentoId, erro: mensagemDeErro(erro) });
  }
}

// Conversa AGENDA do canal do consultório (modo AGENDA + canalWhatsAppId do
// canal, §10.16). Separada da conversa LEAD em que o webhook grava as
// mensagens do paciente nesse número.
async function gravarNoHistorico(p: {
  clinicaId: string;
  canalWhatsAppId: string;
  pacienteId: string;
  telefoneE164: string;
  texto: string;
  wamid: string | null;
  janelaAbertaAte: Date | null;
  agora: Date;
}) {
  const chave = {
    clinicaId: p.clinicaId,
    telefone: p.telefoneE164,
    modo: "AGENDA",
    canalWhatsAppId: p.canalWhatsAppId,
  };
  let conversa = await prisma.conversaWhatsapp.findFirst({ where: chave, select: { id: true } });
  if (!conversa) {
    conversa = await prisma.conversaWhatsapp.create({
      data: { ...chave, pacienteId: p.pacienteId, janelaAbertaAte: p.janelaAbertaAte, ultimaMensagemEm: p.agora },
      select: { id: true },
    });
  } else {
    await prisma.conversaWhatsapp.update({
      where: { id: conversa.id },
      data: { ultimaMensagemEm: p.agora, ...(p.janelaAbertaAte ? { janelaAbertaAte: p.janelaAbertaAte } : {}) },
    });
  }
  await prisma.mensagemWhatsapp.create({
    data: {
      conversaId: conversa.id,
      direcao: "saida",
      texto: p.texto,
      tipo: TIPO_MENSAGEM_LEMBRETE_30MIN,
      respondidaPorIa: false,
      wamid: p.wamid,
    },
  });
}

// Trava do modo LEAD (§10.15): houve aviso de 30 min para esse telefone pelo
// canal nas últimas 24h? Usada pelo webhook para a IA do lead não responder
// quem está respondendo ao aviso (inclusive números de teste, que ignoram a
// regra de paciente cadastrado).
export async function houveLembrete30minRecente(
  clinicaId: string,
  canalWhatsAppId: string,
  telefone: string,
  agora: Date = new Date()
): Promise<boolean> {
  const telefones = [...new Set([telefone, normalizarTelefoneE164(telefone)].filter((t): t is string => !!t))];
  const mensagem = await prisma.mensagemWhatsapp.findFirst({
    where: {
      tipo: TIPO_MENSAGEM_LEMBRETE_30MIN,
      direcao: "saida",
      criadoEm: { gte: new Date(agora.getTime() - JANELA_24H_MS) },
      conversa: { clinicaId, canalWhatsAppId, modo: "AGENDA", telefone: { in: telefones } },
    },
    select: { id: true },
  });
  return mensagem !== null;
}
