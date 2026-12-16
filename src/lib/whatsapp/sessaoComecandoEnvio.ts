import { prisma } from "@/lib/prisma";
import { registrarLog } from "@/lib/auditoria";
import { primeiroNome } from "@/lib/templatesMensagem";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { canalDeEnvioDaConversa } from "@/lib/whatsapp/canal";
import { enviarTemplateCorpoBotaoUrl } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import { gravarSaidaNaConversaDoPaciente } from "@/lib/whatsapp/historicoConsultorio";
import {
  LOG_SESSAO_COMECANDO_SEM_LINK,
  MOTIVOS_LINK,
  TIPO_MENSAGEM_SESSAO_COMECANDO,
  janelaSessaoComecando,
  motivoPularSessaoComecando,
  modeloSessaoComecandoV2Ativo,
  planejarSessaoComecando,
  sessaoComecandoAtivo,
} from "@/lib/whatsapp/sessaoComecando";

// Orquestração do aviso "sessão começando" (ARCHITECTURE.md §10.25), chamada
// pelo cron GET /api/cron/whatsapp-sessao-comecando a cada minuto. Sempre
// pelo modelo sessao_comecando, pelo número do consultório. Nunca lança por
// sessão: erro de uma vai para `falhas` e o lote segue.

type Pulado = { agendamentoId: string; motivo: string };
type Falha = { agendamentoId: string; erro: string };

export interface ResumoSessaoComecando {
  ativo: boolean;
  avaliados: number;
  enviados: number;
  pulados: Pulado[];
  falhas: Falha[];
  erro?: string;
}

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

export async function processarSessaoComecando(
  agora: Date = new Date(),
  env: Record<string, string | undefined> = process.env
): Promise<ResumoSessaoComecando> {
  const resumo: ResumoSessaoComecando = { ativo: sessaoComecandoAtivo(env), avaliados: 0, enviados: 0, pulados: [], falhas: [] };
  if (!resumo.ativo) return resumo;

  const registro = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
  if (!registro) {
    console.error("[sessao comecando] CanalWhatsApp do consultório não encontrado");
    return { ...resumo, erro: "canal do consultório não encontrado" };
  }
  const canal = canalDeEnvioDaConversa(registro);
  const { inicio, fim } = janelaSessaoComecando(agora);

  // Pré-filtro no banco; online e link são conferidos em
  // motivoPularSessaoComecando (para o log de link ruim).
  const candidatos = await prisma.agendamento.findMany({
    where: {
      clinicaId: registro.clinicaId,
      inicio: { gte: inicio, lte: fim },
      status: "AGENDADA",
      confirmada: true,
      arquivada: false,
      sessaoComecandoEnviadoEm: null,
      pacienteId: { not: null }, // exclui reunião de mentoria
    },
    select: {
      id: true,
      inicio: true,
      status: true,
      confirmada: true,
      arquivada: true,
      pacienteId: true,
      sessaoComecandoEnviadoEm: true,
      linkMeet: true,
      tipoSessao: { select: { ehOnline: true } },
      paciente: { select: { nome: true, telefone: true, tipoSessao: { select: { ehOnline: true } } } },
    },
    orderBy: { inicio: "asc" },
  });
  resumo.avaliados = candidatos.length;

  for (const ag of candidatos) {
    const motivo = motivoPularSessaoComecando(
      {
        ...ag,
        telefonePaciente: ag.paciente?.telefone ?? null,
        tipoSessaoPaciente: ag.paciente?.tipoSessao ?? null,
      },
      agora
    );
    if (motivo || !ag.paciente || !ag.linkMeet) {
      resumo.pulados.push({ agendamentoId: ag.id, motivo: motivo ?? "sem_paciente" });
      if (motivo && MOTIVOS_LINK.has(motivo)) await registrarLinkRuim(registro.clinicaId, ag, motivo);
      continue;
    }
    const telefoneE164 = normalizarTelefoneE164(ag.paciente.telefone!)!;
    const plano = planejarSessaoComecando(primeiroNome(ag.paciente.nome), ag.linkMeet, modeloSessaoComecandoV2Ativo(env));

    // Reserva atômica antes de enviar (cron a cada minuto: a sessão aparece
    // em 2–3 execuções, e duas podem se sobrepor). Falha no envio desfaz.
    const marcadoEm = new Date();
    let reservado = false;
    let enviado = false;
    try {
      const reserva = await prisma.agendamento.updateMany({
        where: { id: ag.id, sessaoComecandoEnviadoEm: null, inicio: ag.inicio },
        data: { sessaoComecandoEnviadoEm: marcadoEm },
      });
      if (reserva.count === 0) {
        resumo.pulados.push({ agendamentoId: ag.id, motivo: "ja_enviado" });
        continue;
      }
      reservado = true;

      const resultado = await enviarTemplateCorpoBotaoUrl(
        telefoneE164,
        plano.nomeTemplate,
        plano.parametros,
        plano.sufixoBotaoUrl,
        canal
      );
      if (!resultado.sucesso) {
        resumo.falhas.push({ agendamentoId: ag.id, erro: resultado.erro ?? "falha no envio" });
        continue; // o finally desfaz a reserva
      }
      enviado = true;
      resumo.enviados++;
      console.log("[sessao comecando] enviado", { agendamentoId: ag.id, wamid: resultado.wamid });

      try {
        await gravarSaidaNaConversaDoPaciente({
          clinicaId: registro.clinicaId,
          canalWhatsAppId: registro.id,
          pacienteId: ag.pacienteId,
          telefones: [resultado.waId ?? null, telefoneE164],
          texto: plano.texto,
          tipo: TIPO_MENSAGEM_SESSAO_COMECANDO,
          wamid: resultado.wamid ?? null,
          agendamentoId: ag.id,
        });
      } catch (erro) {
        console.error("[sessao comecando] enviado, mas falhou ao gravar no histórico", {
          agendamentoId: ag.id,
          erro: mensagemDeErro(erro),
        });
      }
    } catch (erro) {
      console.error("[sessao comecando] erro ao processar agendamento", { agendamentoId: ag.id, erro: mensagemDeErro(erro) });
      if (!enviado) resumo.falhas.push({ agendamentoId: ag.id, erro: mensagemDeErro(erro) });
    } finally {
      if (reservado && !enviado) {
        await prisma.agendamento
          .updateMany({ where: { id: ag.id, sessaoComecandoEnviadoEm: marcadoEm }, data: { sessaoComecandoEnviadoEm: null } })
          .catch((erro) => console.error("[sessao comecando] falha ao desfazer reserva", { agendamentoId: ag.id, erro: mensagemDeErro(erro) }));
      }
    }
  }
  return resumo;
}

// Sessão online confirmada sem link no padrão: não envia e registra no log de
// auditoria uma vez por sessão/horário (a sessão aparece em 2–3 execuções do
// cron; o log não se repete). Falha no log só vai para o console.
async function registrarLinkRuim(
  clinicaId: string,
  ag: { id: string; inicio: Date; linkMeet: string | null; paciente: { nome: string } | null },
  motivo: string
) {
  const chave = `sessão ${ag.id} às ${ag.inicio.toISOString()}`;
  console.warn("[sessao comecando] não enviado: link do Meet", { agendamentoId: ag.id, motivo });
  try {
    const jaRegistrado = await prisma.logAuditoria.findFirst({
      where: { clinicaId, acao: LOG_SESSAO_COMECANDO_SEM_LINK, detalhe: { contains: chave } },
      select: { id: true },
    });
    if (jaRegistrado) return;
    const descricao = motivo === "sem_link" ? "sem link do Meet" : `link fora do padrão https://meet.google.com/... ("${ag.linkMeet}")`;
    await registrarLog(
      clinicaId,
      null,
      LOG_SESSAO_COMECANDO_SEM_LINK,
      `Aviso "sessão começando" NÃO enviado para ${ag.paciente?.nome ?? "(sem nome)"}: ${descricao} (${chave}).`
    );
  } catch (erro) {
    console.error("[sessao comecando] falha ao registrar link ruim no log", { agendamentoId: ag.id, erro: mensagemDeErro(erro) });
  }
}
