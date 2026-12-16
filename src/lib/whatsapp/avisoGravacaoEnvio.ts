import { prisma } from "@/lib/prisma";
import { registrarLog } from "@/lib/auditoria";
import { formatarDataCurtaSP, formatarHoraSP } from "@/lib/timezone";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { canalDeEnvioDaConversa, parseNumerosTeste } from "@/lib/whatsapp/canal";
import { enviarTemplateCorpoBotaoUrl } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import { gravarSaidaNaConversaDoPaciente } from "@/lib/whatsapp/historicoConsultorio";
import { enviarAvisoEquipe } from "@/lib/whatsapp/avisoEquipe";
import {
  LOG_AVISO_GRAVACAO_ENVIADO,
  LOG_AVISO_GRAVACAO_NAO_ENCONTRADA,
  LOG_AVISO_GRAVACAO_NAO_ENVIADO,
  LOG_AVISO_GRAVACAO_SIMULADO,
  TIPO_MENSAGEM_AVISO_GRAVACAO,
  destinatarioPermitidoAvisoGravacao,
  escolherSessaoGravada,
  extrairPastaIdDrive,
  flagsAvisoGravacao,
  janelaGravacao,
  planejarAvisoGravacao,
  type MotivoSessaoNaoEncontrada,
} from "@/lib/whatsapp/avisoGravacao";

// Orquestração do aviso "gravação disponível" (ARCHITECTURE.md §10.26),
// chamada por POST /api/gravacao-movida. Vínculo SEMPRE pela sessão:
// pastaId → paciente(s) cujo pastaDriveUrl é essa pasta → sessão delas que
// começa perto de dataHoraGravacao, conferida pelo nome do arquivo. Nunca
// procura a paciente pelo nome (há duplicadas no cadastro).

export interface EntradaGravacaoMovida {
  pastaId: string;
  nomeArquivo: string;
  dataHoraGravacao: Date;
}

export type SituacaoGravacaoMovida =
  | "enviado"
  | "ja_enviado"
  | "simulado" // desligado ou fora dos números de teste: só registrou no log
  | "nao_encontrada"
  | "nao_enviado" // sessão achada, mas sem telefone válido / sem dados do modelo
  | "falha_envio";

export interface ResultadoGravacaoMovida {
  situacao: SituacaoGravacaoMovida;
  agendamentoId?: string;
  motivo?: string;
}

// Aviso de "não achei a sessão" à equipe no máximo uma vez a cada 6h por
// pasta: gravação e transcrição chegam separadas e cairiam no mesmo problema.
const INTERVALO_AVISO_EQUIPE_MS = 6 * 60 * 60 * 1000;

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

function descreverGravacao(e: EntradaGravacaoMovida): string {
  return `arquivo "${e.nomeArquivo}", pasta ${e.pastaId}, gravação de ${formatarDataCurtaSP(e.dataHoraGravacao)} às ${formatarHoraSP(e.dataHoraGravacao)}`;
}

const DESCRICAO_MOTIVO: Record<MotivoSessaoNaoEncontrada, string> = {
  pasta_sem_paciente: "nenhuma paciente cadastrada com essa pasta do Drive",
  nenhuma_sessao: "nenhuma sessão da paciente perto do horário da gravação",
  nome_nao_confere: "a sessão do horário não confere com o nome do arquivo",
  mais_de_uma_sessao: "mais de uma sessão possível",
};

export async function processarGravacaoMovida(
  entrada: EntradaGravacaoMovida,
  env: Record<string, string | undefined> = process.env,
  agora: Date = new Date()
): Promise<ResultadoGravacaoMovida> {
  const registro = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
  if (!registro) throw new Error("canal do consultório não encontrado");
  const clinicaId = registro.clinicaId;

  // contains só pré-filtra; a igualdade exata do id vem de extrairPastaIdDrive.
  const pacientes = (
    await prisma.paciente.findMany({
      where: { clinicaId, pastaDriveUrl: { contains: entrada.pastaId } },
      select: { id: true, nome: true, pastaDriveUrl: true },
    })
  ).filter((p) => extrairPastaIdDrive(p.pastaDriveUrl) === entrada.pastaId);

  if (pacientes.length === 0) {
    return naoEncontrada(clinicaId, entrada, "pasta_sem_paciente", null, env, agora);
  }

  const { inicio, fim, origem } = janelaGravacao(entrada.dataHoraGravacao, entrada.nomeArquivo);
  const sessoes = await prisma.agendamento.findMany({
    where: {
      clinicaId,
      pacienteId: { in: pacientes.map((p) => p.id) },
      inicio: { gte: inicio, lte: fim },
      arquivada: false,
      status: { not: "CANCELADA" },
    },
    select: {
      id: true,
      inicio: true,
      pacienteId: true,
      numeroSessao: true,
      totalPacote: true,
      avisoGravacaoEnviadoEm: true,
      paciente: { select: { nome: true, telefone: true } },
      tipoSessao: { select: { nome: true, ehAtendimentoUnico: true } },
    },
    orderBy: { inicio: "asc" },
  });

  const escolha = escolherSessaoGravada(sessoes, entrada.nomeArquivo);
  if (!("sessao" in escolha)) {
    console.warn("[aviso gravacao] janela usada", { origem, inicio: inicio.toISOString(), fim: fim.toISOString() });
    return naoEncontrada(clinicaId, entrada, escolha.motivo, pacientes[0].nome, env, agora);
  }
  const sessao = escolha.sessao;
  const nomePaciente = sessao.paciente?.nome ?? pacientes[0].nome;
  const chave = `sessão ${sessao.id} de ${formatarDataCurtaSP(sessao.inicio)} às ${formatarHoraSP(sessao.inicio)}`;

  if (sessao.avisoGravacaoEnviadoEm) return { situacao: "ja_enviado", agendamentoId: sessao.id };

  const plano = planejarAvisoGravacao(sessao, entrada.pastaId);
  const telefoneE164 = sessao.paciente?.telefone ? normalizarTelefoneE164(sessao.paciente.telefone) : null;
  if (!plano || !telefoneE164) {
    const motivo = !plano ? "sem número do pacote nem tipo da sessão para o modelo" : "telefone da paciente ausente ou inválido";
    await registrarEAvisar(
      clinicaId,
      LOG_AVISO_GRAVACAO_NAO_ENVIADO,
      `Aviso de gravação NÃO enviado para ${nomePaciente}: ${motivo} (${chave}; ${descreverGravacao(entrada)}).`,
      `⚠️ Aviso de gravação não enviado\nPaciente: ${nomePaciente}\nMotivo: ${motivo}\nArquivo: ${entrada.nomeArquivo}`,
      env
    );
    return { situacao: "nao_enviado", agendamentoId: sessao.id, motivo };
  }

  const flags = flagsAvisoGravacao(env);
  const permitido = destinatarioPermitidoAvisoGravacao(telefoneE164, flags.somenteTeste, parseNumerosTeste(env.WHATSAPP_LEAD_TESTE_NUMEROS));
  if (!flags.ativo || !permitido) {
    const motivo = !flags.ativo ? "WHATSAPP_AVISO_GRAVACAO_ATIVO desligado" : "WHATSAPP_AVISO_GRAVACAO_SOMENTE_TESTE: número fora da lista de teste";
    await registrarSimulado(clinicaId, chave, nomePaciente, telefoneE164, plano.texto, motivo);
    return { situacao: "simulado", agendamentoId: sessao.id, motivo };
  }

  // Reserva atômica antes de enviar: gravação e transcrição podem chegar
  // juntas. Recusa da Meta desfaz a reserva (o próximo arquivo tenta de novo).
  const marcadoEm = new Date();
  const reserva = await prisma.agendamento.updateMany({
    where: { id: sessao.id, avisoGravacaoEnviadoEm: null },
    data: { avisoGravacaoEnviadoEm: marcadoEm },
  });
  if (reserva.count === 0) return { situacao: "ja_enviado", agendamentoId: sessao.id };

  let resultado: Awaited<ReturnType<typeof enviarTemplateCorpoBotaoUrl>>;
  try {
    resultado = await enviarTemplateCorpoBotaoUrl(
      telefoneE164,
      plano.nomeTemplate,
      plano.parametros,
      plano.sufixoBotaoUrl,
      canalDeEnvioDaConversa(registro)
    );
  } catch (erro) {
    resultado = { sucesso: false, erro: mensagemDeErro(erro) };
  }

  if (!resultado.sucesso) {
    await prisma.agendamento
      .updateMany({ where: { id: sessao.id, avisoGravacaoEnviadoEm: marcadoEm }, data: { avisoGravacaoEnviadoEm: null } })
      .catch((erro) => console.error("[aviso gravacao] falha ao desfazer reserva", { agendamentoId: sessao.id, erro: mensagemDeErro(erro) }));
    const motivo = `a Meta recusou o envio (${resultado.erro ?? "erro desconhecido"})`;
    await registrarEAvisar(
      clinicaId,
      LOG_AVISO_GRAVACAO_NAO_ENVIADO,
      `Aviso de gravação NÃO enviado para ${nomePaciente}: ${motivo} (${chave}; ${descreverGravacao(entrada)}).`,
      `⚠️ Aviso de gravação não enviado\nPaciente: ${nomePaciente}\nMotivo: ${motivo}\nArquivo: ${entrada.nomeArquivo}`,
      env
    );
    return { situacao: "falha_envio", agendamentoId: sessao.id, motivo };
  }

  console.log("[aviso gravacao] enviado", { agendamentoId: sessao.id, wamid: resultado.wamid });
  await registrarLog(clinicaId, null, LOG_AVISO_GRAVACAO_ENVIADO, `Aviso de gravação enviado para ${nomePaciente} (${chave}; ${descreverGravacao(entrada)}).`);
  try {
    await gravarSaidaNaConversaDoPaciente({
      clinicaId,
      canalWhatsAppId: registro.id,
      pacienteId: sessao.pacienteId,
      telefones: [resultado.waId ?? null, telefoneE164],
      texto: plano.texto,
      tipo: TIPO_MENSAGEM_AVISO_GRAVACAO,
      wamid: resultado.wamid ?? null,
      agendamentoId: sessao.id,
    });
  } catch (erro) {
    console.error("[aviso gravacao] enviado, mas falhou ao gravar no histórico", { agendamentoId: sessao.id, erro: mensagemDeErro(erro) });
  }
  return { situacao: "enviado", agendamentoId: sessao.id };
}

// Não achou a sessão (ou achou mais de uma): não envia, registra no log e
// avisa a equipe com o nome do arquivo (no máximo 1 aviso a cada 6h por pasta).
async function naoEncontrada(
  clinicaId: string,
  entrada: EntradaGravacaoMovida,
  motivo: MotivoSessaoNaoEncontrada,
  nomePaciente: string | null,
  env: Record<string, string | undefined>,
  agora: Date
): Promise<ResultadoGravacaoMovida> {
  const descricao = DESCRICAO_MOTIVO[motivo];
  console.warn("[aviso gravacao] sessão não encontrada", { pastaId: entrada.pastaId, motivo });
  let avisarEquipe = true;
  try {
    const recente = await prisma.logAuditoria.findFirst({
      where: {
        clinicaId,
        acao: LOG_AVISO_GRAVACAO_NAO_ENCONTRADA,
        detalhe: { contains: `pasta ${entrada.pastaId}` },
        criadoEm: { gte: new Date(agora.getTime() - INTERVALO_AVISO_EQUIPE_MS) },
      },
      select: { id: true },
    });
    avisarEquipe = !recente;
  } catch (erro) {
    console.error("[aviso gravacao] falha ao consultar o log", { erro: mensagemDeErro(erro) });
  }
  await registrarLog(
    clinicaId,
    null,
    LOG_AVISO_GRAVACAO_NAO_ENCONTRADA,
    `Aviso de gravação NÃO enviado: ${descricao}${nomePaciente ? ` (paciente da pasta: ${nomePaciente})` : ""} (${descreverGravacao(entrada)}).`
  );
  if (avisarEquipe) {
    await enviarAvisoEquipe(
      `⚠️ Gravação movida sem sessão correspondente: a paciente não foi avisada\nPaciente: ${nomePaciente ?? "não identificada"}\nMotivo: ${descricao}\nArquivo: ${entrada.nomeArquivo}`,
      env
    );
  }
  return { situacao: "nao_encontrada", motivo };
}

async function registrarEAvisar(
  clinicaId: string,
  acao: string,
  detalhe: string,
  textoEquipe: string,
  env: Record<string, string | undefined>
): Promise<void> {
  console.warn("[aviso gravacao]", detalhe);
  await registrarLog(clinicaId, null, acao, detalhe);
  await enviarAvisoEquipe(textoEquipe, env);
}

// Modo desligado / fora dos números de teste: registra o que teria enviado,
// uma vez por sessão (gravação e transcrição chamariam duas vezes).
async function registrarSimulado(
  clinicaId: string,
  chave: string,
  nomePaciente: string,
  telefone: string,
  texto: string,
  motivo: string
): Promise<void> {
  console.log("[aviso gravacao] não enviado (simulado)", { chave, motivo });
  try {
    const jaRegistrado = await prisma.logAuditoria.findFirst({
      where: { clinicaId, acao: LOG_AVISO_GRAVACAO_SIMULADO, detalhe: { contains: chave } },
      select: { id: true },
    });
    if (jaRegistrado) return;
    await registrarLog(
      clinicaId,
      null,
      LOG_AVISO_GRAVACAO_SIMULADO,
      `Aviso de gravação NÃO enviado (${motivo}). Teria enviado para ${nomePaciente} (${telefone}), ${chave}:\n${texto}`
    );
  } catch (erro) {
    console.error("[aviso gravacao] falha ao registrar simulado no log", { erro: mensagemDeErro(erro) });
  }
}
