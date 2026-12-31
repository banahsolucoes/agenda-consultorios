import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";
import { modeloPrimeiroContatoRecebido } from "@/lib/whatsapp/leadsPlanilha";
import { inicioJanelaHumano } from "@/lib/whatsapp/zerarTeste";
import { MODELO, enviarNotificacaoHumano } from "@/lib/ia/responderWhatsapp";
import {
  ESTADO_AGUARDANDO_HUMANO,
  ESTADO_ENCERRADA,
  HISTORICO_MAX_MENSAGENS,
  JANELA_HUMANO_RECENTE_MS,
  LEGENDA_MIDIA_KIT,
  MAX_RESPOSTAS_IA_POR_CONVERSA,
  RESUMO_LIMITE_IA,
  SAIDA_LEAD_SCHEMA,
  TIPOS_SAIDA_AUTOMATICA,
  contarRespostasIa,
  esperaRespostaMs,
  faixaDigitandoLeadMs,
  garantirEntregaOuPassagem,
  houveMensagemHumanaRecente,
  iaLeadHabilitada,
  montarContexto,
  montarHistorico,
  motivoParaNaoResponder,
  normalizarSaidaLead,
  planejarEnvios,
  respostaAnteriorInterrompida,
  removerRepeticoesLead,
  saidaLeadSemEmojisAlegres,
  ajustesBaloesLead,
  tempoDigitacaoMs,
  type SaidaLead,
} from "@/lib/ia/leadRegras";
import {
  enviarBotoes,
  enviarDigitando,
  enviarDocumento,
  enviarMensagemLivre,
} from "@/lib/whatsapp/enviarMensagem";
import { ajustarLinkCurso, montarInstrucoesLead, perguntouValorAvaliacao, protegerAssunto } from "@/lib/ia/cursoMentoriaRegras";
import { consultarAlunoDoCurso } from "@/lib/whatsapp/alunosCursoSheets";
import type { CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";
import { aguardarVezDeResponder, chegouMensagemNova, liberarTrava, ultimaEntradaLida } from "@/lib/ia/filaResposta";

// IA do modo LEAD (ARCHITECTURE.md §10.14). Chamada pelo webhook via after(),
// depois do 200. Nunca lança: qualquer erro é logado (sem token) e a conversa
// fica como está.

// Caminho relativo à raiz do projeto. Na Vercel o arquivo entra no bundle da
// função do webhook por outputFileTracingIncludes (next.config.ts).
export const CAMINHO_PROMPT_LEAD = "src/lib/whatsapp/prompts/lead-consultorio.md";
export const CAMINHO_PROMPT_CURSO = "src/lib/whatsapp/prompts/curso-mentoria.md"; // §10.36

const NOME_ARQUIVO_MIDIA_KIT = "Midia Kit - Dra. Pamela Rachid.pdf";
const CAMINHO_PUBLICO_MIDIA_KIT = "/midia-kit-pamela-rachid.pdf";
// Versão do arquivo na URL: a Meta guarda em cache a mídia baixada por link,
// pela URL. Ao trocar o PDF em public/, mude este valor para o próximo envio
// buscar o arquivo novo.
export const VERSAO_MIDIA_KIT = "2026-12-10";
const APP_URL_PADRAO = "https://agenda.banahdigital.com.br";

const promptsEmCache = new Map<string, string>();

function carregarPrompt(caminho: string): string | null {
  const emCache = promptsEmCache.get(caminho);
  if (emCache) return emCache;
  try {
    const texto = readFileSync(path.join(process.cwd(), caminho), "utf8");
    promptsEmCache.set(caminho, texto);
    return texto;
  } catch (erro) {
    console.error(`[lead ia] não foi possível ler ${caminho}:`, erro instanceof Error ? erro.message : "erro desconhecido");
    return null;
  }
}

export function carregarPromptLead(): string | null {
  return carregarPrompt(CAMINHO_PROMPT_LEAD);
}

// Texto bruto, ainda com as marcas [ATE_31_12] (montarInstrucoesLead as trata).
export function carregarPromptCurso(): string | null {
  return carregarPrompt(CAMINHO_PROMPT_CURSO);
}

export function urlMidiaKit(): string {
  const base = (process.env.APP_URL || APP_URL_PADRAO).replace(/\/+$/, "");
  return `${base}${CAMINHO_PUBLICO_MIDIA_KIT}?v=${VERSAO_MIDIA_KIT}`;
}

const ANTHROPIC_TIMEOUT_MS = 20_000;

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

export interface ResponderLeadParams {
  conversaId: string;
  mensagemId: string; // MensagemWhatsapp de entrada que disparou a chamada
  wamidEntrada: string | null; // wamid dessa mensagem, para o "digitando..."
  telefone: string;
  nomeContato: string | null;
  canal: CanalWhatsAppResolvido;
  // Lead da planilha (§10.17): palavra do CTA e origem vêm da conversa.
  palavraCta?: string | null;
  origem?: "pessoa_escreveu" | "planilha";
}

export async function responderMensagemLead(params: ResponderLeadParams): Promise<void> {
  try {
    await responder(params);
  } catch (erro) {
    console.error(`[lead ia] falha inesperada (conversa ${params.conversaId}):`, mensagemDeErro(erro));
  }
}

// Houve mensagem humana (eco do app ou envio pelo inbox) nas últimas 24h?
// Usada pelo webhook antes de agendar a IA e aqui antes de enviar (canal LEAD).
export async function consultarHumanoRecente(conversaId: string, agora = new Date()): Promise<boolean> {
  // Conversa de teste zerada (§10.24): só conta o que veio depois do reset.
  const conversa = await prisma.conversaWhatsapp.findUnique({ where: { id: conversaId }, select: { zeradoEm: true } });
  const recentes = await prisma.mensagemWhatsapp.findMany({
    where: {
      conversaId,
      direcao: "saida",
      respondidaPorIa: false,
      // Saídas automáticas (modelo da planilha §10.17, confirmação do dia §10.18).
      tipo: { notIn: [...TIPOS_SAIDA_AUTOMATICA] },
      criadoEm: { gte: inicioJanelaHumano(agora, JANELA_HUMANO_RECENTE_MS, conversa?.zeradoEm) },
    },
    select: { direcao: true, respondidaPorIa: true, criadoEm: true, tipo: true },
    take: 1,
  });
  return houveMensagemHumanaRecente(recentes, agora);
}

async function estadoAtual(conversaId: string) {
  return prisma.conversaWhatsapp.findUnique({
    where: { id: conversaId },
    select: { estado: true, janelaAbertaAte: true, zeradoEm: true },
  });
}

async function responder(params: ResponderLeadParams): Promise<void> {
  const { conversaId, mensagemId } = params;

  // Sem "digitando..." na chegada: ele só aparece em enviarSaida, antes de
  // cada mensagem que de fato vai sair. Se alguma trava (rajada, estado,
  // janela, limite) ou a própria IA decidir não responder, a pessoa não vê
  // "digitando..." sem resposta.

  // Espera a pessoa parar de escrever e pega a vez na conversa (§10.33): se
  // chegou mensagem mais nova, a chamada dela é que responde (lendo todas).
  const vez = await aguardarVezDeResponder({ conversaId, mensagemId, esperaMs: esperaRespostaMs(process.env) });
  if ("desistiu" in vez) {
    console.log("[lead ia] sem resposta", { conversaId, motivo: vez.desistiu });
    return;
  }
  try {
    await responderNaVez(params);
  } finally {
    await liberarTrava(conversaId, vez.dono);
  }
}

async function responderNaVez(params: ResponderLeadParams): Promise<void> {
  const { conversaId, mensagemId, wamidEntrada, telefone, nomeContato, canal, palavraCta, origem } = params;

  const conversa = await estadoAtual(conversaId);
  if (!conversa) return;
  // A rajada já foi conferida em aguardarVezDeResponder.
  const motivo = motivoParaNaoResponder({
    iaHabilitada: iaLeadHabilitada(process.env),
    estadoConversa: conversa.estado,
    mensagemId,
    ultimaEntradaId: mensagemId,
  });
  if (motivo) {
    console.log("[lead ia] sem resposta", { conversaId, motivo });
    return;
  }

  // Conversa de teste zerada (§10.24): histórico e limite de respostas da IA
  // recomeçam no reset.
  const historico = await prisma.mensagemWhatsapp.findMany({
    where: { conversaId, ...(conversa.zeradoEm ? { criadoEm: { gte: conversa.zeradoEm } } : {}) },
    orderBy: [{ criadoEm: "asc" }, { id: "asc" }],
    select: { id: true, direcao: true, texto: true, tipo: true, respondidaPorIa: true },
  });
  // Marco: a última mensagem da pessoa que esta resposta leu (pode ser mais
  // nova que a que disparou). Mensagem depois dela interrompe o envio.
  const ultimaLidaId = ultimaEntradaLida(historico);

  if (contarRespostasIa(historico) >= MAX_RESPOSTAS_IA_POR_CONVERSA) {
    console.log("[lead ia] limite de respostas atingido", { conversaId });
    await passarParaHumano({ conversaId, telefone, nomeContato, resumo: RESUMO_LIMITE_IA });
    return;
  }

  if (!conversa.janelaAbertaAte || conversa.janelaAbertaAte.getTime() < Date.now()) {
    console.error(`[lead ia] janela de 24h fechada (conversa ${conversaId})`);
    return;
  }

  const turnos = montarHistorico(historico, HISTORICO_MAX_MENSAGENS);
  // Se a última fala já é da clínica (ex.: humano respondeu pelo inbox durante
  // a espera), não há o que responder.
  if (turnos.length === 0 || turnos[turnos.length - 1].role !== "user") {
    console.log("[lead ia] última fala não é do lead, sem resposta", { conversaId });
    return;
  }

  const prompt = carregarPromptLead();
  const promptCurso = carregarPromptCurso();
  if (!prompt || !promptCurso) return;

  // Já comprou o curso? (§10.36) Nunca lança; "não sei" segue como lead.
  const aluno = await consultarAlunoDoCurso(telefone);
  const agora = new Date();
  const instrucoes = montarInstrucoesLead({ promptLead: prompt, promptCurso, aluno, agora });
  const contexto = montarContexto({
    agora,
    alunoDoCurso: aluno,
    nomeContato,
    palavraCta: palavraCta ?? null,
    origem: origem ?? "pessoa_escreveu",
    modeloPlanilha: modeloPrimeiroContatoRecebido(historico),
    respostaAnteriorInterrompida: respostaAnteriorInterrompida(historico),
  });

  let saida: SaidaLead | null;
  try {
    // Timeout e 1 retry limitam o pior caso da chamada a ~40s, para caber no
    // maxDuration do webhook junto com a rajada e os envios (ver §10.14).
    const client = new Anthropic({ timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 1 });
    const response = await client.messages.create({
      model: MODELO,
      max_tokens: 2048,
      system: `${instrucoes}\n\n${contexto}`,
      output_config: { format: { type: "json_schema", schema: SAIDA_LEAD_SCHEMA } },
      messages: turnos,
    });
    const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    saida = normalizarSaidaLead(textBlock?.text ?? null);
    if (!saida) {
      console.error("[lead ia] saída inválida do modelo, nada enviado", {
        conversaId,
        stopReason: response.stop_reason,
      });
      return;
    }
    // Curso, mentoria, aluno ou reembolso (§10.36): sem PDF, convite, textos
    // fixos nem valor da avaliação; reembolso sempre passa para humano.
    const protegida = protegerAssunto(saida, {
      promptLead: prompt,
      promptCurso,
      aluno,
      perguntouValorAvaliacao: perguntouValorAvaliacao(turnos),
      agora,
    });
    saida = protegida.saida;
    console.log("[lead ia] assunto", {
      conversaId,
      assunto: saida.assunto,
      alunoDoCurso: aluno.situacao,
      retiradas: protegida.retiradas,
      reembolsoForcado: protegida.reembolsoForcado,
    });
    // Sem repetir frase já enviada; apresentação da Dra. e mídia kit uma vez só
    // por conversa (§10.33). Antes de garantirEntregaOuPassagem: se não sobrar
    // nada, vira passagem para humano.
    const semRepeticao = removerRepeticoesLead(saida, {
      textosEnviados: historico.filter((m) => m.direcao === "saida").map((m) => m.texto),
      midiaKitJaEnviado: historico.some((m) => m.direcao === "saida" && m.tipo === "documento"),
    });
    if (semRepeticao.removidas.length > 0) {
      console.log("[lead ia] frases repetidas removidas", { conversaId, removidas: semRepeticao.removidas.length });
    }
    saida = semRepeticao.saida;
    // Nunca abrir com "Entendi"; Especial de Natal só até 23/12; no bloco da
    // apresentação, PDF depois da autoridade e promoção antes do convite (§10.34).
    saida = ajustesBaloesLead(saida, {
      agora: new Date(),
      textosEnviados: historico.filter((m) => m.direcao === "saida").map((m) => m.texto),
      prompt,
    });
    // Nunca terminar em "já te passo"/"vou verificar" sem entregar: vira
    // passagem para humano, com aviso à pessoa e à equipe.
    const garantida = garantirEntregaOuPassagem(saida);
    if (garantida.motivo) {
      console.warn("[lead ia] resposta sem entrega, passando para humano", {
        conversaId,
        motivo: garantida.motivo,
        stopReason: response.stop_reason,
      });
      saida = garantida.saida;
    }
    // Link da página do curso: entra se a IA esqueceu; não sai em passagem por
    // saúde (§10.36). Depois de decidida a passagem para humano.
    const comLink = ajustarLinkCurso(saida, {
      promptCurso,
      aluno,
      turnos,
      textosEnviados: historico.filter((m) => m.direcao === "saida").map((m) => m.texto),
    });
    if (comLink.link) console.log("[lead ia] link do curso", { conversaId, link: comLink.link });
    saida = comLink.saida;
    // Acolhimento de luto/doença: nenhum emoji alegre, nem nas frases fixas.
    saida = saidaLeadSemEmojisAlegres(saida);
  } catch (erro) {
    console.error(`[lead ia] falha na API da Anthropic (conversa ${conversaId}):`, mensagemDeErro(erro));
    return;
  }

  // Um humano pode ter assumido durante a chamada da IA.
  const depois = await estadoAtual(conversaId);
  if (!depois || depois.estado === ESTADO_AGUARDANDO_HUMANO || depois.estado === ESTADO_ENCERRADA) {
    console.log("[lead ia] conversa mudou de estado durante a chamada, nada enviado", { conversaId });
    return;
  }
  // Canal do consultório: humano pode ter respondido pelo inbox durante a
  // chamada (o envio pelo inbox não muda o estado para aguardando_humano).
  if (canal.tipo === "LEAD" && (await consultarHumanoRecente(conversaId))) {
    console.log("[lead ia] humano respondeu durante a chamada, nada enviado", { conversaId });
    return;
  }

  const enviou = await enviarSaida({ conversaId, telefone, canal, wamidEntrada, ultimaLidaId }, saida);
  // Interrompida por mensagem nova: a chamada dessa mensagem reprocessa a
  // conversa e decide de novo passagem/encerramento.
  if (enviou === "interrompida") return;

  if (saida.passarParaHumano) {
    await passarParaHumano({ conversaId, telefone, nomeContato, resumo: saida.passarParaHumano.resumo });
  } else if (saida.encerrar) {
    await prisma.conversaWhatsapp.updateMany({
      where: { id: conversaId, estado: { notIn: [ESTADO_AGUARDANDO_HUMANO, ESTADO_ENCERRADA] } },
      data: { estado: ESTADO_ENCERRADA },
    });
  }
}

// Envia na ordem (mídia kit na posição pedida, ver planejarEnvios), sempre pelo
// canal da conversa. Antes de cada envio mostra "digitando..." e espera um
// tempo proporcional ao texto (tempoDigitacaoMs). Para no primeiro erro (o
// resto ficaria fora de ordem). Grava cada mensagem enviada como saída da IA.
// Logo antes de cada envio confere se a pessoa mandou mensagem nova (§10.33):
// se mandou, não envia o resto ("interrompida"). A saída é gravada com o
// horário dessa conferência, então mensagem que chega durante o envio fica
// depois dela no histórico e a próxima chamada a responde.
async function enviarSaida(
  ctx: {
    conversaId: string;
    telefone: string;
    canal: CanalWhatsAppResolvido;
    wamidEntrada: string | null;
    ultimaLidaId: string | null;
  },
  saida: SaidaLead
): Promise<"enviada" | "interrompida" | "falhou"> {
  const { conversaId, telefone, canal, wamidEntrada, ultimaLidaId } = ctx;
  const faixaDigitando = faixaDigitandoLeadMs(process.env);
  for (const envio of planejarEnvios(saida)) {
    if (wamidEntrada) await enviarDigitando(canal, wamidEntrada);
    await esperar(tempoDigitacaoMs(envio, faixaDigitando));

    const conferidoEm = new Date();
    if (await chegouMensagemNova(conversaId, ultimaLidaId)) {
      console.log("[lead ia] mensagem nova da pessoa, resto da resposta não enviado", { conversaId, tipo: envio.tipo });
      return "interrompida";
    }

    let resultado;
    let textoGravado: string;
    if (envio.tipo === "livre") {
      resultado = await enviarMensagemLivre(telefone, envio.texto, canal);
      textoGravado = envio.texto;
    } else if (envio.tipo === "botoes") {
      resultado = await enviarBotoes(telefone, envio.texto, envio.botoes, canal);
      textoGravado = `${envio.texto}\n[Botões: ${envio.botoes.join(" | ")}]`;
    } else {
      resultado = await enviarDocumento(telefone, urlMidiaKit(), NOME_ARQUIVO_MIDIA_KIT, canal, LEGENDA_MIDIA_KIT);
      textoGravado = `[Mídia kit enviado: ${NOME_ARQUIVO_MIDIA_KIT}]\n${LEGENDA_MIDIA_KIT}`;
    }

    if (!resultado.sucesso) {
      console.error(`[lead ia] falha ao enviar ${envio.tipo} (conversa ${conversaId}):`, resultado.erro);
      return "falhou";
    }

    await prisma.mensagemWhatsapp.create({
      data: {
        conversaId,
        direcao: "saida",
        texto: textoGravado,
        tipo: envio.tipo,
        respondidaPorIa: true,
        wamid: resultado.wamid ?? null,
        criadoEm: conferidoEm,
      },
    });
    await prisma.conversaWhatsapp.update({ where: { id: conversaId }, data: { ultimaMensagemEm: new Date() } });
  }
  return "enviada";
}

// Transição para "aguardando_humano" + aviso para a equipe, só quando esta
// chamada foi quem mudou o estado (mesmo padrão do modo AGENDA).
async function passarParaHumano(params: {
  conversaId: string;
  telefone: string;
  nomeContato: string | null;
  resumo: string;
}): Promise<void> {
  const transicao = await prisma.conversaWhatsapp.updateMany({
    where: { id: params.conversaId, estado: { notIn: [ESTADO_AGUARDANDO_HUMANO, ESTADO_ENCERRADA] } },
    data: { estado: ESTADO_AGUARDANDO_HUMANO },
  });
  if (transicao.count === 0) return;

  await enviarNotificacaoHumano(
    `⚠️ Lead para atendimento humano\n` +
      `Nome: ${params.nomeContato ?? "não informado"}\n` +
      `Telefone: ${params.telefone}\n` +
      `Resumo: ${params.resumo || "(sem resumo)"}`
  );
}
