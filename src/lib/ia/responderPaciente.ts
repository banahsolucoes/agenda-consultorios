import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";
import { MODELO, enviarNotificacaoHumano } from "@/lib/ia/responderWhatsapp";
import {
  ESTADO_AGUARDANDO_HUMANO,
  HISTORICO_MAX_MENSAGENS,
  entradaDisparaResposta,
  esperaRespostaMs,
  houveMensagemHumanaRecente,
  montarHistorico,
  tempoDigitacaoMs,
} from "@/lib/ia/leadRegras";
import {
  SAIDA_PACIENTE_SCHEMA,
  aplicarTravasPaciente,
  saidaPacienteSemEmojisAlegres,
  handoffPendente,
  iaPacienteHabilitada,
  montarContextoPaciente,
  motivoNaoResponderPaciente,
  normalizarSaidaPaciente,
  type DadosPaciente,
} from "@/lib/ia/pacienteRegras";
import { resumoPacotePaciente } from "@/lib/funil";
import { desdeZerado } from "@/lib/whatsapp/zerarTeste";
import { enviarDigitando, enviarMensagemLivre } from "@/lib/whatsapp/enviarMensagem";
import type { CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";
import { aguardarVezDeResponder, chegouMensagemNova, liberarTrava, ultimaEntradaLida } from "@/lib/ia/filaResposta";

// IA do modo PACIENTE (ARCHITECTURE.md §10.22): paciente ativo escrevendo no
// número do consultório. Chamada pelo webhook via after(). Responde link do
// Meet, endereço, política e pacote com os dados do sistema; o resto passa
// para a equipe. Nunca lança.

export const CAMINHO_PROMPT_PACIENTE = "src/lib/whatsapp/prompts/paciente-consultorio.md";
const ANTHROPIC_TIMEOUT_MS = 20_000;
const HISTORICO_CONSULTA = 200; // mensagens lidas para as travas (24h, handoff)
// Sessão em andamento ainda conta como "próxima" (link durante a sessão).
const TOLERANCIA_SESSAO_EM_ANDAMENTO_MS = 60 * 60 * 1000;

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

let promptEmCache: string | null = null;
export function carregarPromptPaciente(): string | null {
  if (promptEmCache) return promptEmCache;
  try {
    promptEmCache = readFileSync(path.join(process.cwd(), CAMINHO_PROMPT_PACIENTE), "utf8");
    return promptEmCache;
  } catch (erro) {
    console.error(`[paciente ia] não foi possível ler ${CAMINHO_PROMPT_PACIENTE}:`, mensagemDeErro(erro));
    return null;
  }
}

export interface ResponderPacienteParams {
  conversaId: string;
  mensagemId: string;
  wamidEntrada: string | null;
  telefone: string;
  pacienteId: string;
  canal: CanalWhatsAppResolvido;
}

export async function responderMensagemPaciente(params: ResponderPacienteParams): Promise<void> {
  try {
    await responder(params);
  } catch (erro) {
    console.error(`[paciente ia] falha inesperada (conversa ${params.conversaId}):`, mensagemDeErro(erro));
  }
}

async function carregarConversa(conversaId: string) {
  const [conversa, recentes] = await Promise.all([
    prisma.conversaWhatsapp.findUnique({ where: { id: conversaId }, select: { estado: true, janelaAbertaAte: true, zeradoEm: true } }),
    prisma.mensagemWhatsapp.findMany({
      where: { conversaId },
      orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
      take: HISTORICO_CONSULTA,
      select: { id: true, direcao: true, texto: true, tipo: true, respondidaPorIa: true, criadoEm: true },
    }),
  ]);
  // Conversa de teste zerada (§10.24): travas e histórico só depois do reset.
  return { conversa, mensagens: desdeZerado(recentes.reverse(), conversa?.zeradoEm) };
}

// Próxima sessão e pacote, com a mesma contagem do Funil (resumoPacotePaciente).
export async function carregarDadosPaciente(pacienteId: string, agora: Date): Promise<DadosPaciente | null> {
  const paciente = await prisma.paciente.findUnique({
    where: { id: pacienteId },
    select: {
      nome: true,
      tipoSessao: { select: { ehOnline: true } },
      pacotes: { select: { id: true, tipo: true, status: true, dataInicial: true, criadoEm: true, validadeExtraDias: true } },
      agendamentos: {
        select: {
          pacoteId: true,
          inicio: true,
          status: true,
          arquivada: true,
          criadoEm: true,
          linkMeet: true,
          tipoSessao: { select: { ehOnline: true, ehAtendimentoUnico: true } },
        },
      },
    },
  });
  if (!paciente) return null;

  const sessoes = paciente.agendamentos.map((a) => ({
    pacoteId: a.pacoteId,
    inicio: a.inicio,
    status: a.status,
    arquivada: a.arquivada,
    criadoEm: a.criadoEm,
    ehAtendimentoUnico: a.tipoSessao?.ehAtendimentoUnico ?? false,
  }));
  const limite = agora.getTime() - TOLERANCIA_SESSAO_EM_ANDAMENTO_MS;
  const proxima = paciente.agendamentos
    .filter((a) => !a.arquivada && (a.status === "AGENDADA" || a.status === "REAGENDADA") && a.inicio.getTime() >= limite)
    .sort((a, b) => a.inicio.getTime() - b.inicio.getTime())[0];

  return {
    agora,
    nome: paciente.nome,
    proximaSessao: proxima
      ? {
          inicio: proxima.inicio,
          ehOnline: proxima.tipoSessao?.ehOnline ?? paciente.tipoSessao?.ehOnline ?? null,
          linkMeet: proxima.linkMeet,
        }
      : null,
    pacote: resumoPacotePaciente({ pacotes: paciente.pacotes, sessoes }, agora),
  };
}

async function responder(params: ResponderPacienteParams): Promise<void> {
  const { conversaId, mensagemId } = params;

  // Sem "digitando..." na chegada: só antes de cada mensagem que vai sair
  // (laço de envio abaixo). Trava (equipe nas últimas 24h, encaminhamento
  // pendente, janela) ou resposta vazia da IA → nenhum "digitando...".
  // Espera a pessoa parar de escrever e pega a vez na conversa (§10.33).
  const vez = await aguardarVezDeResponder({ conversaId, mensagemId, esperaMs: esperaRespostaMs(process.env) });
  if ("desistiu" in vez) {
    console.log("[paciente ia] sem resposta", { conversaId, motivo: vez.desistiu });
    return;
  }
  try {
    await responderNaVez(params);
  } finally {
    await liberarTrava(conversaId, vez.dono);
  }
}

async function responderNaVez(params: ResponderPacienteParams): Promise<void> {
  const { conversaId, mensagemId, wamidEntrada, telefone, pacienteId, canal } = params;

  const agora = new Date();
  const { conversa, mensagens } = await carregarConversa(conversaId);
  if (!conversa) return;
  const ultimaEntrada = [...mensagens].reverse().find(entradaDisparaResposta);
  // Marco do que esta resposta leu (pode ser mais nova que a que disparou).
  const ultimaLidaId = ultimaEntradaLida(mensagens);
  const motivo = motivoNaoResponderPaciente({
    iaHabilitada: iaPacienteHabilitada(process.env),
    mensagemId,
    // A rajada já foi conferida em aguardarVezDeResponder.
    ultimaEntradaId: mensagemId,
    humanoRecente: houveMensagemHumanaRecente(mensagens, agora),
    handoffPendente: handoffPendente(conversa.estado, mensagens),
    janelaAberta: Boolean(conversa.janelaAbertaAte && conversa.janelaAbertaAte.getTime() > agora.getTime()),
  });
  if (motivo) {
    console.log("[paciente ia] sem resposta", { conversaId, motivo });
    return;
  }

  const turnos = montarHistorico(mensagens, HISTORICO_MAX_MENSAGENS);
  if (turnos.length === 0 || turnos[turnos.length - 1].role !== "user") {
    console.log("[paciente ia] última fala não é do paciente, sem resposta", { conversaId });
    return;
  }

  const prompt = carregarPromptPaciente();
  const dados = await carregarDadosPaciente(pacienteId, agora);
  if (!prompt || !dados) return;

  let saida;
  try {
    const client = new Anthropic({ timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 1 });
    const response = await client.messages.create({
      model: MODELO,
      max_tokens: 1024,
      system: `${prompt}\n\n${montarContextoPaciente(dados)}`,
      output_config: { format: { type: "json_schema", schema: SAIDA_PACIENTE_SCHEMA } },
      messages: turnos,
    });
    const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    saida = normalizarSaidaPaciente(textBlock?.text ?? null);
    if (!saida) {
      console.error("[paciente ia] saída inválida do modelo, nada enviado", { conversaId, stopReason: response.stop_reason });
      return;
    }
  } catch (erro) {
    console.error(`[paciente ia] falha na API da Anthropic (conversa ${conversaId}):`, mensagemDeErro(erro));
    return;
  }

  const travada = aplicarTravasPaciente(saida);
  if (travada.motivo) console.warn("[paciente ia] trava aplicada", { conversaId, motivo: travada.motivo });
  saida = travada.saida;
  // Acolhimento de luto/doença: nenhum emoji alegre, nem na frase de encaminhar.
  saida = saidaPacienteSemEmojisAlegres(saida);

  // A equipe pode ter escrito durante a chamada da IA.
  const depois = await carregarConversa(conversaId);
  if (houveMensagemHumanaRecente(depois.mensagens, new Date()) || handoffPendente(depois.conversa?.estado ?? "", depois.mensagens)) {
    console.log("[paciente ia] equipe assumiu durante a chamada, nada enviado", { conversaId });
    return;
  }

  for (const texto of saida.mensagens) {
    if (wamidEntrada) await enviarDigitando(canal, wamidEntrada);
    await esperar(tempoDigitacaoMs({ tipo: "livre", texto }));
    // Mensagem nova da pessoa: não manda o resto; a chamada dela reprocessa
    // (§10.33). Gravada com o horário da conferência (ver responderLead).
    const conferidoEm = new Date();
    if (await chegouMensagemNova(conversaId, ultimaLidaId)) {
      console.log("[paciente ia] mensagem nova da pessoa, resto da resposta não enviado", { conversaId });
      return;
    }
    const resultado = await enviarMensagemLivre(telefone, texto, canal);
    if (!resultado.sucesso) {
      console.error(`[paciente ia] falha ao enviar (conversa ${conversaId}):`, resultado.erro);
      break;
    }
    await prisma.mensagemWhatsapp.create({
      data: { conversaId, direcao: "saida", texto, tipo: "livre", respondidaPorIa: true, wamid: resultado.wamid ?? null, criadoEm: conferidoEm },
    });
    await prisma.conversaWhatsapp.update({ where: { id: conversaId }, data: { ultimaMensagemEm: new Date() } });
  }

  if (saida.passarParaHumano) {
    await passarParaEquipe({
      conversaId,
      telefone,
      nome: dados.nome,
      resumo: saida.passarParaHumano.resumo,
      mensagem: ultimaEntrada?.texto ?? "",
    });
  }
}

// aguardando_humano + aviso à equipe. No consultório a conversa costuma já
// estar em aguardando_humano por causa dos ecos do celular, então o aviso sai
// sempre que a IA encaminha (a IA não encaminha de novo enquanto o
// encaminhamento estiver pendente: handoffPendente).
async function passarParaEquipe(p: { conversaId: string; telefone: string; nome: string; resumo: string; mensagem: string }) {
  await prisma.conversaWhatsapp.update({ where: { id: p.conversaId }, data: { estado: ESTADO_AGUARDANDO_HUMANO } });
  await enviarNotificacaoHumano(
    [
      "⚠️ Paciente para atendimento humano",
      `Nome: ${p.nome}`,
      `Telefone: ${p.telefone}`,
      `Resumo: ${p.resumo || "(sem resumo)"}`,
      ...(p.mensagem ? [`Mensagem: ${p.mensagem}`] : []),
    ].join("\n")
  );
}
