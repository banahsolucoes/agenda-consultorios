import { prisma } from "@/lib/prisma";
import { primeiroNome } from "@/lib/templatesMensagem";
import { chaveTelefoneFunil } from "@/lib/funil";
import { canalDeEnvioDaConversa } from "@/lib/whatsapp/canal";
import { enviarBotoes } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import {
  TEXTO_JANELA_FECHADA,
  TIPO_MENSAGEM_CONFIRMACAO_INDIVIDUAL,
  TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL,
  confirmacaoDiaAtiva,
  estadoConfirmacaoIndividual,
  formatarDataConfirmacaoDia,
  formatarHoraConfirmacaoDia,
  payloadsBotoesConfirmacaoDia,
  perguntaPopupConfirmacaoIndividual,
  textoConfirmacaoIndividual,
  traduzirErroEnvioIndividual,
  type EstadoConfirmacaoIndividual,
} from "@/lib/whatsapp/confirmacaoDia";

// Confirmação individual (ARCHITECTURE.md §10.18): o 1º botão do cartão da
// agenda envia, pela janela de 24h aberta no canal do consultório, uma
// mensagem interativa com os botões CONFDIA:SIM|NAO:<id>. Usa o mesmo estado
// da confirmação do dia (confirmacaoDiaEnviadaEm, mensagem gravada na
// conversa LEAD com agendamentoId), então a resposta (botão ou digitada)
// segue exatamente o tratamento de confirmacaoDiaEnvio.ts. Sem modelo da Meta.

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

interface ConversaCandidata {
  id: string;
  telefone: string;
  pacienteId: string | null;
  janelaAbertaAte: Date | null;
}

// Conversa do paciente com janela aberta: mesmo pacienteId ou mesma chave de
// telefone do Funil (celular BR com ou sem o 9º dígito). Se houver mais de
// uma, a de janela mais longa. null = janela fechada ou conversa inexistente.
export function escolherConversaJanelaAberta(
  conversas: ConversaCandidata[],
  paciente: { id: string; telefone: string | null },
  agora: Date
): ConversaCandidata | null {
  const chave = chaveTelefoneFunil(paciente.telefone);
  let melhor: ConversaCandidata | null = null;
  for (const c of conversas) {
    if (!c.janelaAbertaAte || c.janelaAbertaAte.getTime() <= agora.getTime()) continue;
    const doPaciente = c.pacienteId === paciente.id || (chave !== null && chaveTelefoneFunil(c.telefone) === chave);
    if (!doPaciente) continue;
    if (!melhor || c.janelaAbertaAte.getTime() > melhor.janelaAbertaAte!.getTime()) melhor = c;
  }
  return melhor;
}

async function carregar(clinicaId: string, agendamentoId: string) {
  const ag = await prisma.agendamento.findUnique({
    where: { id: agendamentoId },
    select: {
      id: true,
      clinicaId: true,
      inicio: true,
      status: true,
      confirmada: true,
      arquivada: true,
      pacienteId: true,
      confirmacaoDiaEnviadaEm: true,
      confirmacaoDiaResposta: true,
      paciente: { select: { id: true, nome: true, telefone: true } },
    },
  });
  return ag && ag.clinicaId === clinicaId ? ag : null;
}

type Sessao = NonNullable<Awaited<ReturnType<typeof carregar>>>;

async function canalDoConsultorio(clinicaId: string) {
  const canal = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true, ativo: true },
  });
  if (!canal || canal.clinicaId !== clinicaId) return { canal: null, erro: "canal do consultório não encontrado" };
  if (!canal.ativo) return { canal: null, erro: "canal do consultório inativo" };
  return { canal, erro: null };
}

async function conversaAberta(clinicaId: string, canalId: string, ag: Sessao, agora: Date) {
  if (!ag.paciente) return null;
  const conversas = await prisma.conversaWhatsapp.findMany({
    where: { clinicaId, canalWhatsAppId: canalId, modo: "LEAD", janelaAbertaAte: { gt: agora } },
    select: { id: true, telefone: true, pacienteId: true, janelaAbertaAte: true },
  });
  return escolherConversaJanelaAberta(conversas, ag.paciente, agora);
}

function estadoDaSessao(ag: Sessao, env: Record<string, string | undefined>, erroCanal: string | null, agora: Date) {
  return estadoConfirmacaoIndividual({
    ...ag,
    telefonePaciente: ag.paciente?.telefone ?? null,
    ativa: confirmacaoDiaAtiva(env),
    erroCanal,
    agora,
  });
}

// ---------------------------------------------------------------------------
// Estado para o popup

export type RespostaEstadoIndividual =
  | { encontrada: false }
  | {
      encontrada: true;
      pergunta: string;
      estado: EstadoConfirmacaoIndividual;
      janelaAberta: boolean; // só calculada quando dá para enviar/reenviar
      avisoJanela: string | null; // TEXTO_JANELA_FECHADA quando daria para enviar, mas a janela está fechada
    };

export async function estadoConfirmacaoIndividualSessao(
  clinicaId: string,
  agendamentoId: string,
  env: Record<string, string | undefined> = process.env,
  agora = new Date()
): Promise<RespostaEstadoIndividual> {
  const ag = await carregar(clinicaId, agendamentoId);
  if (!ag) return { encontrada: false };
  const { canal, erro } = await canalDoConsultorio(clinicaId);
  const estado = estadoDaSessao(ag, env, erro, agora);
  const podeEnviar = estado.estado === "elegivel" || estado.estado === "aguardando";
  const janelaAberta = podeEnviar && canal ? (await conversaAberta(clinicaId, canal.id, ag, agora)) !== null : false;
  return {
    encontrada: true,
    pergunta: perguntaPopupConfirmacaoIndividual(ag.paciente?.nome ?? "(sem nome)", ag.inicio),
    estado,
    janelaAberta,
    avisoJanela: podeEnviar && !janelaAberta ? TEXTO_JANELA_FECHADA : null,
  };
}

// ---------------------------------------------------------------------------
// Envio

export type ResultadoEnvioIndividual =
  | { ok: true; nome: string; enviadaEm: Date }
  | { ok: false; erro: string };

// reenviar=false só envia se nada foi enviado ainda (protege do clique
// duplo); reenviar=true substitui o pedido anterior sem resposta: a resposta
// à mensagem antiga deixa de valer (ehModeloAtual).
export async function enviarConfirmacaoIndividual(
  clinicaId: string,
  agendamentoId: string,
  opcoes: { reenviar: boolean },
  env: Record<string, string | undefined> = process.env,
  agora = new Date()
): Promise<ResultadoEnvioIndividual> {
  const ag = await carregar(clinicaId, agendamentoId);
  if (!ag) return { ok: false, erro: "Sessão não encontrada." };
  const { canal: registro, erro: erroCanal } = await canalDoConsultorio(clinicaId);
  const estado = estadoDaSessao(ag, env, erroCanal, agora);
  if (estado.estado === "confirmada") return { ok: false, erro: "Já confirmada." };
  if (estado.estado === "inelegivel") return { ok: false, erro: `Não dá para enviar: ${estado.motivo}.` };
  if (estado.estado === "aguardando" && !opcoes.reenviar) {
    return { ok: false, erro: "A confirmação já foi enviada e aguarda resposta. Use Reenviar." };
  }
  const conversa = await conversaAberta(clinicaId, registro!.id, ag, agora);
  if (!conversa) return { ok: false, erro: TEXTO_JANELA_FECHADA };

  // Reserva atômica sobre o valor lido: dois cliques não enviam duas vezes,
  // e uma resposta ou mudança de horário no meio do caminho cancela o envio.
  const anterior = ag.confirmacaoDiaEnviadaEm;
  const marcadoEm = new Date();
  const reserva = await prisma.agendamento.updateMany({
    where: {
      id: ag.id,
      confirmacaoDiaEnviadaEm: anterior,
      confirmacaoDiaResposta: null,
      confirmada: false,
      status: "AGENDADA",
      arquivada: false,
      inicio: ag.inicio,
    },
    data: { confirmacaoDiaEnviadaEm: marcadoEm },
  });
  if (reserva.count === 0) return { ok: false, erro: "A sessão mudou enquanto enviava. Abra de novo e confira." };

  const texto = textoConfirmacaoIndividual(
    primeiroNome(ag.paciente!.nome),
    formatarDataConfirmacaoDia(ag.inicio),
    formatarHoraConfirmacaoDia(ag.inicio)
  );
  let enviado = false;
  try {
    const resultado = await enviarBotoes(
      conversa.telefone,
      texto,
      TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL,
      canalDeEnvioDaConversa(registro),
      payloadsBotoesConfirmacaoDia(ag.id)
    );
    if (!resultado.sucesso) return { ok: false, erro: traduzirErroEnvioIndividual(resultado.erro) };
    enviado = true;

    try {
      // Na conversa da janela: é nela que o webhook grava a resposta.
      await prisma.mensagemWhatsapp.create({
        data: {
          conversaId: conversa.id,
          direcao: "saida",
          texto,
          tipo: TIPO_MENSAGEM_CONFIRMACAO_INDIVIDUAL,
          respondidaPorIa: false,
          wamid: resultado.wamid ?? null,
          agendamentoId: ag.id,
        },
      });
      await prisma.conversaWhatsapp.update({ where: { id: conversa.id }, data: { ultimaMensagemEm: marcadoEm } });
    } catch (erro) {
      // Enviada e marcada; o botão ainda casa pelo id (CONFDIA:…).
      console.error("[confirmação individual] enviada, mas falhou ao gravar no histórico", {
        agendamentoId: ag.id,
        erro: mensagemDeErro(erro),
      });
    }
    return { ok: true, nome: ag.paciente!.nome, enviadaEm: marcadoEm };
  } catch (erro) {
    console.error("[confirmação individual] erro ao enviar", { agendamentoId: ag.id, erro: mensagemDeErro(erro) });
    return { ok: false, erro: traduzirErroEnvioIndividual(mensagemDeErro(erro)) };
  } finally {
    if (!enviado) {
      await prisma.agendamento
        .updateMany({ where: { id: ag.id, confirmacaoDiaEnviadaEm: marcadoEm }, data: { confirmacaoDiaEnviadaEm: anterior } })
        .catch((erro) =>
          console.error("[confirmação individual] falha ao desfazer reserva", { agendamentoId: ag.id, erro: mensagemDeErro(erro) })
        );
    }
  }
}
