import { prisma } from "@/lib/prisma";
import { resumoPacotePaciente } from "@/lib/funil";
import { nomeSessao } from "@/lib/blocoAgenda";
import { TIMEZONE } from "@/lib/timezone";
import { limitesDoDiaSP } from "@/lib/whatsapp/confirmacaoDiaEnvio";
import type { InterpretacaoComando } from "@/lib/whatsapp/comandoEquipe";
import {
  consultaPorPaciente,
  resolverPaciente,
  respostaAgendaDia,
  respostaConfirmacaoPaciente,
  respostaModalidadePaciente,
  respostaPacotePaciente,
  respostaProximaSessao,
  respostaSessaoPaciente,
  textoPacienteNaoEncontrada,
  textoQualPaciente,
  textoSemPacienteCitada,
  type SessaoConsulta,
} from "@/lib/whatsapp/consultaEquipe";

// Consultas da equipe pelo WhatsApp do consultório (ARCHITECTURE.md §10.23):
// lê o banco e devolve o texto da resposta. SOMENTE LEITURA: aqui só existem
// findMany/findFirst; nada é criado, alterado, confirmado ou cancelado.
// Sessões da clínica toda (a sessão não tem profissional).

const SELECT_SESSAO = {
  id: true,
  inicio: true,
  duracaoMin: true,
  status: true,
  arquivada: true,
  linkMeet: true,
  confirmada: true,
  confirmacaoDiaEnviadaEm: true,
  confirmacaoDiaResposta: true,
  alunoId: true,
  tipoSessao: { select: { ehOnline: true } },
  paciente: { select: { nome: true, tipoSessao: { select: { ehOnline: true } } } },
  aluno: { select: { nomeCompleto: true } },
} as const;

type LinhaSessao = {
  id: string;
  inicio: Date;
  duracaoMin: number;
  status: string;
  arquivada: boolean;
  linkMeet: string | null;
  confirmada: boolean;
  confirmacaoDiaEnviadaEm: Date | null;
  confirmacaoDiaResposta: string | null;
  alunoId: string | null;
  tipoSessao: { ehOnline: boolean } | null;
  paciente: { nome: string; tipoSessao: { ehOnline: boolean } | null } | null;
  aluno: { nomeCompleto: string } | null;
};

function paraConsulta(s: LinhaSessao): SessaoConsulta {
  return {
    id: s.id,
    inicio: s.inicio,
    duracaoMin: s.duracaoMin,
    status: s.status,
    arquivada: s.arquivada,
    nome: nomeSessao(s) || "(sem nome)",
    mentoria: !s.paciente && Boolean(s.alunoId),
    ehOnline: s.tipoSessao?.ehOnline ?? s.paciente?.tipoSessao?.ehOnline ?? null,
    linkMeet: s.linkMeet,
    confirmada: s.confirmada,
    confirmacaoEnviadaEm: s.confirmacaoDiaEnviadaEm,
    confirmacaoResposta: s.confirmacaoDiaResposta,
  };
}

const COM_PACIENTE_OU_MENTORADO = { OR: [{ pacienteId: { not: null } }, { alunoId: { not: null } }] };

// Devolve o texto da resposta à equipe.
export async function responderConsultaEquipe(p: {
  clinicaId: string;
  interpretacao: InterpretacaoComando;
  agora: Date;
}): Promise<string> {
  const { clinicaId, interpretacao: i, agora } = p;
  const incluirCanceladas = i.incluirCanceladas === true;

  if (i.consulta === "PROXIMA_SESSAO") {
    const sessoes = await prisma.agendamento.findMany({
      where: {
        clinicaId,
        ...COM_PACIENTE_OU_MENTORADO,
        inicio: { gt: agora },
        status: { in: ["AGENDADA", "REAGENDADA"] },
        arquivada: false,
      },
      select: SELECT_SESSAO,
      orderBy: { inicio: "asc" },
      take: 10,
    });
    return respostaProximaSessao(sessoes.map(paraConsulta), agora);
  }

  if (i.consulta === "AGENDA_DIA") {
    const dataISO = i.data ?? agora.toLocaleDateString("en-CA", { timeZone: TIMEZONE });
    const limites = limitesDoDiaSP(dataISO);
    if (!limites) return "Não entendi qual dia. Pode mandar a data (ex.: 16/12)?";
    const sessoes = await prisma.agendamento.findMany({
      where: { clinicaId, ...COM_PACIENTE_OU_MENTORADO, inicio: { gte: limites.inicio, lt: limites.fim } },
      select: SELECT_SESSAO,
      orderBy: { inicio: "asc" },
    });
    // Meio-dia do dia pedido: longe da virada para descrever o dia em SP.
    const dia = new Date(limites.inicio.getTime() + 12 * 60 * 60 * 1000);
    return respostaAgendaDia({ dia, sessoes: sessoes.map(paraConsulta), agora, incluirCanceladas });
  }

  if (!i.consulta || !consultaPorPaciente(i.consulta)) return "Não entendi a pergunta.";
  if (!i.paciente) return textoSemPacienteCitada();

  const pacientes = await prisma.paciente.findMany({
    where: { clinicaId },
    select: { id: true, nome: true, statusGeral: true },
  });
  const r = resolverPaciente(i.paciente, pacientes);
  if (r.tipo === "NENHUMA") return textoPacienteNaoEncontrada(i.paciente);
  if (r.tipo === "VARIAS") return textoQualPaciente(i.paciente, r.pacientes);
  const nome = r.paciente.nome;

  if (i.consulta === "PACOTE_PACIENTE") {
    const dados = await prisma.paciente.findFirst({
      where: { id: r.paciente.id, clinicaId },
      select: {
        pacotes: { select: { id: true, tipo: true, status: true, dataInicial: true, criadoEm: true, validadeExtraDias: true } },
        agendamentos: {
          select: { pacoteId: true, inicio: true, status: true, arquivada: true, criadoEm: true, tipoSessao: { select: { ehAtendimentoUnico: true } } },
        },
      },
    });
    const sessoes = (dados?.agendamentos ?? []).map((a) => ({
      pacoteId: a.pacoteId,
      inicio: a.inicio,
      status: a.status,
      arquivada: a.arquivada,
      criadoEm: a.criadoEm,
      ehAtendimentoUnico: a.tipoSessao?.ehAtendimentoUnico ?? false,
    }));
    const pacote = dados ? resumoPacotePaciente({ pacotes: dados.pacotes, sessoes }, agora) : null;
    return respostaPacotePaciente({ nome, pacote, agora });
  }

  const sessoes = (
    await prisma.agendamento.findMany({
      where: { clinicaId, pacienteId: r.paciente.id },
      select: SELECT_SESSAO,
      orderBy: { inicio: "asc" },
    })
  ).map(paraConsulta);

  if (i.consulta === "MODALIDADE_PACIENTE") return respostaModalidadePaciente({ nome, sessoes, agora });
  if (i.consulta === "CONFIRMACAO_PACIENTE") return respostaConfirmacaoPaciente({ nome, sessoes, agora });
  return respostaSessaoPaciente({ nome, sessoes, agora, incluirCanceladas });
}
