import { TIMEZONE, componentesSP, criarDataSP } from "@/lib/timezone";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";

// Confirmação do dia pelo número do consultório (ARCHITECTURE.md §10.18).
// Arquivo sem Prisma e sem rede de propósito: só regras puras, testadas em
// confirmacaoDia.test.ts. Banco + envio ficam em confirmacaoDiaEnvio.ts.

export const TEMPLATE_CONFIRMACAO_DIA = "confirmacao_sessao_dia";
// Versão com o prazo inteiro numa variável ({{4}} = "hoje, às 17h" /
// "amanhã (17/12), às 17h") e a linha dos botões. Só com
// WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO = "true" (ausente = modelo antigo, até a
// Meta aprovar). Mesmos botões, na mesma ordem (o payload depende do índice).
export const TEMPLATE_CONFIRMACAO_DIA_V2 = "confirmacao_sessao_dia_v2";

// MensagemWhatsapp.tipo das mensagens automáticas deste fluxo. Nenhuma conta
// como "humano recente" para as travas do canal LEAD (§10.15).
export const TIPO_MENSAGEM_CONFIRMACAO_DIA = "confirmacao_sessao_dia"; // o modelo
export const TIPO_MENSAGEM_CONFIRMACAO_DIA_SIM = "confirmacao_dia_sim"; // as 3 mensagens do SIM
export const TIPO_MENSAGEM_REAGENDAMENTO_PERGUNTA = "reagendamento_pergunta"; // 1ª fala depois do NÃO
export const TIPO_MENSAGEM_REAGENDAMENTO_FINAL = "reagendamento_final"; // 2ª fala, antes do humano
export const TIPO_MENSAGEM_LINK_MEET_DIA = "link_meet_dia"; // link do Meet automático depois do SIM
// Confirmação individual: o 1º botão do cartão da agenda envia, pela janela de
// 24h aberta, uma mensagem interativa com os mesmos ids de botão do modelo.
export const TIPO_MENSAGEM_CONFIRMACAO_INDIVIDUAL = "confirmacao_sessao_individual";
// Mensagens que PEDEM a confirmação (modelo do lote ou individual). A
// resposta casa com a última delas enviada para a sessão (ehModeloAtual).
export const TIPOS_PEDIDO_CONFIRMACAO = [TIPO_MENSAGEM_CONFIRMACAO_DIA, TIPO_MENSAGEM_CONFIRMACAO_INDIVIDUAL];
export const TIPOS_MENSAGEM_CONFIRMACAO_DIA = [
  TIPO_MENSAGEM_CONFIRMACAO_DIA,
  TIPO_MENSAGEM_CONFIRMACAO_INDIVIDUAL,
  TIPO_MENSAGEM_CONFIRMACAO_DIA_SIM,
  TIPO_MENSAGEM_REAGENDAMENTO_PERGUNTA,
  TIPO_MENSAGEM_REAGENDAMENTO_FINAL,
  TIPO_MENSAGEM_LINK_MEET_DIA,
] as const;

// ConversaWhatsapp.estado depois de um NÃO: a próxima mensagem da pessoa é a
// preferência de dia/período.
export const ESTADO_REAGENDAMENTO = "reagendamento";

export type RespostaConfirmacao = "SIM" | "NAO";

// WHATSAPP_CONFIRMACAO_DIA_ATIVA: só "true" libera o envio. Desligada, o modal
// mostra a prévia e não envia. As respostas aos modelos já enviados continuam
// sendo tratadas.
export function confirmacaoDiaAtiva(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_CONFIRMACAO_DIA_ATIVA === "true";
}

export function modeloConfirmacaoDiaV2Ativo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO === "true";
}

// ---------------------------------------------------------------------------
// Formatos ({{2}}, {{3}}, {{4}})

// "28/11 (sexta-feira)", sem asteriscos (o modelo já tem), calendário de SP.
export function formatarDataConfirmacaoDia(data: Date): string {
  const diaMes = data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TIMEZONE });
  const diaSemana = data.toLocaleDateString("pt-BR", { weekday: "long", timeZone: TIMEZONE }).toLowerCase();
  return `${diaMes} (${diaSemana})`;
}

function horaMinutoComH(h: number, m: number): string {
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}

// "14h30"; "15h" quando os minutos são 00. Horário de SP.
export function formatarHoraConfirmacaoDia(data: Date): string {
  const c = componentesSP(data);
  return horaMinutoComH(c.hora, c.minuto);
}

// Clinica.horarioLimiteConfirmacao ("17:00") → "17h"; "17:30" → "17h30".
// null se o valor salvo não for HH:mm.
export function formatarHorarioLimite(valor: string): string | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(valor.trim());
  if (!m) return null;
  return horaMinutoComH(Number(m[1]), Number(m[2]));
}

// ---------------------------------------------------------------------------
// Prazo da confirmação (modelo v2, fuso de SP)
//   envio antes das 12h      → hoje, no horário limite da clínica (17h)
//   envio a partir das 12h   → amanhã, no horário limite
//   sessão antes desse prazo → 2h antes da sessão
//   2h antes já passou       → o próprio início da sessão (nunca um prazo vencido)

export const HORA_CORTE_PRAZO_CONFIRMACAO = 12;
export const ANTECEDENCIA_PRAZO_CONFIRMACAO_MS = 2 * 60 * 60 * 1000;

function chaveDiaSP(c: { ano: number; mes: number; dia: number }): string {
  return `${c.ano}-${c.mes}-${c.dia}`;
}

// null se o horário limite salvo não for HH:mm.
export function calcularPrazoConfirmacao(p: {
  envio: Date;
  inicioSessao: Date;
  horarioLimite: string; // Clinica.horarioLimiteConfirmacao, "17:00"
}): { prazo: Date; texto: string } | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(p.horarioLimite.trim());
  if (!m) return null;
  const hoje = componentesSP(p.envio);
  const diaBase = hoje.hora < HORA_CORTE_PRAZO_CONFIRMACAO ? hoje : componentesSP(criarDataSP(hoje.ano, hoje.mes, hoje.dia + 1, 12));
  let prazo = criarDataSP(diaBase.ano, diaBase.mes, diaBase.dia, Number(m[1]), Number(m[2]));
  if (p.inicioSessao.getTime() < prazo.getTime()) {
    prazo = new Date(p.inicioSessao.getTime() - ANTECEDENCIA_PRAZO_CONFIRMACAO_MS);
  }
  if (prazo.getTime() <= p.envio.getTime()) prazo = p.inicioSessao;

  const cp = componentesSP(prazo);
  const amanha = componentesSP(criarDataSP(hoje.ano, hoje.mes, hoje.dia + 1, 12));
  const hora = horaMinutoComH(cp.hora, cp.minuto);
  const ddmm = `${String(cp.dia).padStart(2, "0")}/${String(cp.mes).padStart(2, "0")}`;
  let texto: string;
  if (chaveDiaSP(cp) === chaveDiaSP(hoje)) texto = `hoje, às ${hora}`;
  else if (chaveDiaSP(cp) === chaveDiaSP(amanha)) texto = `amanhã (${ddmm}), às ${hora}`;
  else texto = `${ddmm}, às ${hora}`; // não acontece: o prazo fica entre agora e amanhã
  return { prazo, texto };
}

// ---------------------------------------------------------------------------
// Textos (precisam bater exatamente com o aprovado / pedido)

// Linha do "Importante" editada na Meta em 2026-12 ("liberado para outro paciente").
const TEXTO_MODELO =
  "Oiê, {{1}}! Tudo bem? 🌸\n\nEstamos passando para confirmar a sua sessão com a Dra. Pâmela Rachid no dia *{{2}}*, às *{{3}}*. 🗓\n\nPodemos confirmar? ✅\n\n⚠️ *Importante:* se não houver confirmação até hoje, às *{{4}}*, o horário será liberado para outro paciente.";

// Corpo do confirmacao_sessao_dia_v2 (a cadastrar na Meta, texto de 2026-12-21):
// {{4}} é o prazo inteiro. Botões de resposta rápida, nesta ordem: "SIM, confirmo"
// e "NÃO, preciso remarcar".
const TEXTO_MODELO_V2 =
  "Oiê, {{1}}! Tudo bem? 🌸\n\nEstamos passando para confirmar a sua sessão com a Dra. Pâmela Rachid no dia *{{2}}*, às *{{3}}*. 🗓\n\nPodemos confirmar? ✅\n\n⚠️ *Importante:* se não houver confirmação até *{{4}}*, o horário será liberado para outro paciente.\n\n👇 Toque em uma das opções abaixo para responder.";

export function parametrosModeloConfirmacaoDia(p: {
  primeiroNome: string;
  data: string;
  hora: string;
  limite: string;
}): string[] {
  return [p.primeiroNome, p.data, p.hora, p.limite];
}

// Texto gravado no histórico: o corpo do modelo com as variáveis preenchidas.
export function textoModeloConfirmacaoDia(parametros: string[], v2 = false): string {
  return parametros.reduce((t, valor, i) => t.split(`{{${i + 1}}}`).join(valor), v2 ? TEXTO_MODELO_V2 : TEXTO_MODELO);
}

export function textoSessaoConfirmada(data: string, hora: string): string {
  return `Sessão confirmada! 💜 Te esperamos no dia ${data}, às ${hora}.`;
}

export const TEXTO_POLITICA_ATENDIMENTO = `📍 *Política de Atendimento*

1. Confirmação e Cancelamento
* Se houver confirmação e não comparecimento, ou cancelamento com menos de 24h de antecedência, a sessão será considerada como realizada.

2. Disponibilidade de Agenda
* Os atendimentos acontecem de segunda a quinta-feira, das 8h às 18h.
* As reposições devem respeitar essa disponibilidade de horários.

3. Orientações para Sessões Online
* O link de acesso será enviado antes do horário agendado.
* É tolerado até 5 minutos de atraso; após esse tempo, a sessão será realizada apenas com o tempo restante.
* Garanta que o ambiente esteja preparado:
    •    Boa conexão de internet;
    •    Posição sentada, a 90°, com o celular ou computador sobre a mesa (evite segurar nas mãos ou apoiar no colo);
    •    Ambiente silencioso e iluminado;
    •    Bateria carregada do aparelho eletrônico.

4. Orientações para Sessões Presenciais
* Chegue com pelo menos 15 minutos de antecedência, considerando fila na recepção e estacionamento.
* A pontualidade é essencial para não comprometer o tempo da sessão e o atendimento dos pacientes seguintes.

⸻

Essas orientações garantem que sua sessão seja produtiva, eficaz e satisfatória, preservando o tempo e a qualidade de ambas as partes.

✨ Agradecemos sua compreensão.
Ao confirmar a sessão, você declara estar ciente destas orientações. 💬`;

export const TEXTO_VALIDADE_PACOTE = `⏳ *Validade do seu pacote de sessões*

Os pacotes têm prazo de validade, contado a partir da data do pagamento:
• Plano mensal: 30 dias
• Plano bimestral: 60 dias
• Plano trimestral: 90 dias

Para o tratamento trazer resultado, as sessões precisam acontecer *toda semana*. As sessões não realizadas dentro do prazo do pacote *expiram* e são consideradas realizadas, sem possibilidade de reposição depois do vencimento.

Por isso, sempre que precisar remarcar, fale com a gente o quanto antes para encaixarmos dentro do prazo 😊`;

// As 3 mensagens do SIM, nesta ordem.
export function mensagensRespostaSim(data: string, hora: string): string[] {
  return [textoSessaoConfirmada(data, hora), TEXTO_POLITICA_ATENDIMENTO, TEXTO_VALIDADE_PACOTE];
}

export function textoReagendamentoPergunta(primeiroNome: string): string {
  return `Sem problemas, ${primeiroNome}! 😊 Quais dias e períodos (manhã ou tarde) ficam melhores para você? Lembrando que atendemos de segunda a quinta-feira, das 8h às 18h.`;
}

export const TEXTO_REAGENDAMENTO_FINAL =
  "Perfeito! Vamos analisar a agenda da Dra. Pâmela e já te passamos um novo horário 😊";

// ---------------------------------------------------------------------------
// Critério da prévia

export interface AgendamentoCandidato {
  status: string;
  confirmada: boolean;
  arquivada: boolean;
  pacienteId: string | null;
  confirmacaoDiaEnviadaEm: Date | null;
  telefonePaciente: string | null;
}

// Motivo de ficar de fora, ou null se recebe a confirmação. Critério:
// AGENDADA, não confirmada, não arquivada, com paciente (exclui mentoria),
// com telefone válido e sem confirmação já enviada.
export function motivoForaConfirmacaoDia(a: AgendamentoCandidato): string | null {
  if (!a.pacienteId) return "mentoria (sem paciente)";
  if (a.status === "CANCELADA") return "cancelada";
  if (a.status !== "AGENDADA") return `status ${a.status}`;
  if (a.arquivada) return "arquivada";
  if (a.confirmada) return "já confirmada";
  if (a.confirmacaoDiaEnviadaEm) return "já recebeu confirmação";
  const tel = a.telefonePaciente?.trim();
  if (!tel) return "sem telefone";
  if (!normalizarTelefoneE164(tel)) return "telefone inválido";
  return null;
}

// ---------------------------------------------------------------------------
// Confirmação individual (1º botão do cartão da agenda)

// Limite da Meta para o título de botão de resposta (interactive "button").
export const LIMITE_TITULO_BOTAO = 20;
// Mesma ordem dos payloads: índice 0 = SIM, 1 = NÃO. "NÃO, preciso remarcar"
// passaria do limite (21).
export const TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL = ["SIM, confirmo", "Preciso remarcar"];

export function textoConfirmacaoIndividual(primeiroNome: string, data: string, hora: string): string {
  return `Oiê, ${primeiroNome}! 🌸
Para deixarmos tudo certinho, podemos confirmar a sua sessão com a Dra. Pâmela Rachid no dia *${data}*, às *${hora}*? 🗓`;
}

// "sexta-feira 27/11 às 14:30" (calendário de SP), para a pergunta do popup.
export function descreverSessaoPopup(inicio: Date): string {
  const diaSemana = inicio.toLocaleDateString("pt-BR", { weekday: "long", timeZone: TIMEZONE }).toLowerCase();
  const diaMes = inicio.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TIMEZONE });
  const c = componentesSP(inicio);
  return `${diaSemana} ${diaMes} às ${String(c.hora).padStart(2, "0")}:${String(c.minuto).padStart(2, "0")}`;
}

export function perguntaPopupConfirmacaoIndividual(nome: string, inicio: Date): string {
  return `Enviar confirmação pelo WhatsApp do consultório para ${nome} — ${descreverSessaoPopup(inicio)}?`;
}

export const TEXTO_JANELA_FECHADA =
  "A janela de 24h com este paciente está fechada. Use a Confirmação do dia (modelo da Meta) ou peça para ele mandar uma mensagem.";

export interface EntradaConfirmacaoIndividual {
  status: string;
  confirmada: boolean;
  arquivada: boolean;
  pacienteId: string | null;
  telefonePaciente: string | null;
  inicio: Date;
  confirmacaoDiaEnviadaEm: Date | null;
  confirmacaoDiaResposta: string | null;
  ativa: boolean; // WHATSAPP_CONFIRMACAO_DIA_ATIVA
  erroCanal: string | null; // canal do consultório ausente/inativo
  agora: Date;
}

export type EstadoConfirmacaoIndividual =
  | { estado: "elegivel" }
  | { estado: "aguardando"; enviadaEm: Date } // pode reenviar
  | { estado: "confirmada" }
  | { estado: "inelegivel"; motivo: string };

// Mesma elegibilidade da confirmação do dia, mais "a sessão já começou".
// Confirmação já enviada (lote ou individual) e sem resposta = aguardando.
export function estadoConfirmacaoIndividual(e: EntradaConfirmacaoIndividual): EstadoConfirmacaoIndividual {
  const fora = (motivo: string): EstadoConfirmacaoIndividual => ({ estado: "inelegivel", motivo });
  if (!e.pacienteId) return fora("mentoria (sem paciente)");
  if (e.status === "CANCELADA") return fora("sessão cancelada");
  if (e.status !== "AGENDADA") return fora(`sessão com status ${e.status}`);
  if (e.arquivada) return fora("sessão arquivada");
  if (e.confirmada) return { estado: "confirmada" };
  if (e.inicio.getTime() <= e.agora.getTime()) return fora("a sessão já começou");
  const tel = e.telefonePaciente?.trim();
  if (!tel) return fora("paciente sem telefone");
  if (!normalizarTelefoneE164(tel)) return fora("telefone do paciente inválido");
  if (!e.ativa) return fora("envio desligado (WHATSAPP_CONFIRMACAO_DIA_ATIVA)");
  if (e.erroCanal) return fora(e.erroCanal);
  if (e.confirmacaoDiaResposta === "NAO") return fora("o paciente já respondeu NÃO à confirmação");
  if (e.confirmacaoDiaResposta) return { estado: "confirmada" };
  if (e.confirmacaoDiaEnviadaEm) return { estado: "aguardando", enviadaEm: e.confirmacaoDiaEnviadaEm };
  return { estado: "elegivel" };
}

// Erro da Meta → texto para a equipe. 131047 = fora da janela de 24h.
export function traduzirErroEnvioIndividual(erro: string | undefined): string {
  const e = erro ?? "";
  if (/re-?engagement|24 ?h|131047/i.test(e)) return TEXTO_JANELA_FECHADA;
  if (/131026|undeliverable|not a valid whatsapp/i.test(e)) return "Não foi possível entregar: o número pode não ter WhatsApp.";
  return `Falha no envio pelo WhatsApp${e ? `: ${e}` : ""}.`;
}

// ---------------------------------------------------------------------------
// Casamento da resposta

const PREFIXO_PAYLOAD = "CONFDIA";

// Payload de cada botão do modelo: índice 0 = SIM, 1 = NÃO.
export function payloadsBotoesConfirmacaoDia(agendamentoId: string): string[] {
  return [`${PREFIXO_PAYLOAD}:SIM:${agendamentoId}`, `${PREFIXO_PAYLOAD}:NAO:${agendamentoId}`];
}

export function lerPayloadConfirmacaoDia(
  payload: string | null | undefined
): { resposta: RespostaConfirmacao; agendamentoId: string } | null {
  const m = /^CONFDIA:(SIM|NAO):(.+)$/.exec((payload ?? "").trim());
  return m ? { resposta: m[1] as RespostaConfirmacao, agendamentoId: m[2] } : null;
}

// Clique no botão sem payload nosso (ex.: payload padrão = texto do botão).
export function respostaPeloTextoDoBotao(texto: string): RespostaConfirmacao | null {
  const t = normalizarResposta(texto);
  // "SIM"/"NÃO" (modelo antigo) e "SIM, confirmo"/"NÃO, preciso remarcar" (v2).
  if (t === "sim" || t === "sim confirmo") return "SIM";
  if (t === "nao" || t === "nao preciso remarcar") return "NAO";
  return null;
}

function normalizarResposta(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s👍]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const RESPOSTAS_SIM = new Set(["sim", "confirmo", "confirmado", "confirmada", "pode ser", "pode confirmar", "👍"]);
const RESPOSTAS_NAO = new Set(["nao", "nao posso", "remarcar", "quero remarcar", "preciso remarcar"]);

// Resposta digitada a uma confirmação pendente. Lista fechada, frase inteira
// (sem acento, minúsculas, sem pontuação): "sim, mas…" não é SIM.
export function classificarRespostaDigitada(texto: string): RespostaConfirmacao | null {
  const t = normalizarResposta(texto);
  if (!t) return null;
  if (RESPOSTAS_SIM.has(t) || /^👍+$/u.test(t.replace(/\s/g, ""))) return "SIM";
  if (RESPOSTAS_NAO.has(t)) return "NAO";
  return null;
}

export interface EstadoConfirmacao {
  status: string;
  arquivada: boolean;
  inicio: Date;
  confirmacaoDiaEnviadaEm: Date | null;
  confirmacaoDiaResposta: string | null;
}

export type DecisaoResposta =
  | { acao: "confirmar" }
  | { acao: "reagendar" }
  | { acao: "ignorar" } // mesma resposta de novo
  | { acao: "notificar"; motivo: string };

// O que fazer com um SIM/NÃO para este agendamento. `modeloAtual` = o modelo
// respondido é o último enviado para a sessão (false = resposta a um modelo
// anterior a uma mudança de horário).
export function decidirRespostaConfirmacao(
  ag: EstadoConfirmacao,
  resposta: RespostaConfirmacao,
  agora: Date,
  modeloAtual = true
): DecisaoResposta {
  if (!ag.confirmacaoDiaEnviadaEm || !modeloAtual) {
    return { acao: "notificar", motivo: "o horário da sessão mudou depois do envio da confirmação" };
  }
  if (ag.confirmacaoDiaResposta) {
    return ag.confirmacaoDiaResposta === resposta
      ? { acao: "ignorar" }
      : { acao: "notificar", motivo: `mudou a resposta (antes ${ag.confirmacaoDiaResposta === "SIM" ? "SIM" : "NÃO"})` };
  }
  if (ag.status !== "AGENDADA" || ag.arquivada) {
    return { acao: "notificar", motivo: `a sessão não está mais agendada (${ag.status})` };
  }
  if (ag.inicio.getTime() <= agora.getTime()) {
    return { acao: "notificar", motivo: "a sessão já começou ou já passou" };
  }
  return resposta === "SIM" ? { acao: "confirmar" } : { acao: "reagendar" };
}

// ---------------------------------------------------------------------------
// Resposta digitada interpretada pela IA (classificarRespostaConfirmacao.ts)

export type DecisaoClassificacao =
  | { acao: "responder"; resposta: RespostaConfirmacao }
  | { acao: "notificar"; motivo: string };

const DIAS_SEMANA = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];

// Trava determinística depois da IA: o texto cita data, dia da semana ou
// horário diferente da sessão? Comparação no calendário de SP. Na dúvida,
// "diferente" (o caso vai para a equipe, nunca confirma errado).
export function textoCitaOutraDataOuHorario(texto: string, inicio: Date): boolean {
  const c = componentesSP(inicio);
  const diaSemana = DIAS_SEMANA[new Date(Date.UTC(c.ano, c.mes - 1, c.dia)).getUTCDay()];
  const t = texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

  // dd/mm
  for (const m of t.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) {
    if (Number(m[1]) !== c.dia || Number(m[2]) !== c.mes) return true;
  }
  // "dia 2"
  for (const m of t.matchAll(/\bdia (\d{1,2})\b/g)) {
    if (Number(m[1]) !== c.dia) return true;
  }
  // Dia da semana por extenso ("quinta", "quinta-feira", "sábado").
  for (const m of t.matchAll(/\b(domingo|segunda|terca|quarta|quinta|sexta|sabado)\b/g)) {
    if (m[1] !== diaSemana) return true;
  }
  // "16:15", "16h15", "17h", "17 h": hora e minuto exatos.
  for (const m of t.matchAll(/\b(\d{1,2})\s?(?::|h(?![a-z]))\s?(\d{2})?(?!\d)/g)) {
    const hora = Number(m[1]);
    const minuto = m[2] ? Number(m[2]) : 0;
    if (hora > 23 || minuto > 59) continue;
    if (hora !== c.hora || minuto !== c.minuto) return true;
  }
  // "às 16" (sem h nem minutos): só a hora precisa bater.
  for (const m of t.matchAll(/\bas (\d{1,2})(?![\d:h])/g)) {
    const hora = Number(m[1]);
    if (hora <= 23 && hora !== c.hora) return true;
  }
  return false;
}

// Saída da IA → o que fazer. Só SIM/NÃO com confiança alta seguem o fluxo
// dos botões; SIM que cita outra data/horário vai para a equipe.
export function decidirClassificacao(
  saida: { intencao: "SIM" | "NAO" | "OUTRO"; confianca: "alta" | "baixa" } | null,
  texto: string,
  inicio: Date
): DecisaoClassificacao {
  if (!saida) return { acao: "notificar", motivo: "resposta digitada não reconhecida (IA indisponível)" };
  if (saida.intencao === "OUTRO") return { acao: "notificar", motivo: "resposta digitada não reconhecida (IA: outro assunto)" };
  if (saida.confianca !== "alta") {
    return { acao: "notificar", motivo: `resposta digitada não reconhecida (IA: ${saida.intencao === "SIM" ? "SIM" : "NÃO"} com confiança baixa)` };
  }
  if (saida.intencao === "SIM" && textoCitaOutraDataOuHorario(texto, inicio)) {
    return { acao: "notificar", motivo: "resposta cita data ou horário diferente da sessão" };
  }
  return { acao: "responder", resposta: saida.intencao };
}
