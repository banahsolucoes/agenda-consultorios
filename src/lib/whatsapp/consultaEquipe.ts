import { TIMEZONE } from "@/lib/timezone";
import { formatarHoraConfirmacaoDia } from "@/lib/whatsapp/confirmacaoDia";
import { casaNome, type TipoConsulta } from "@/lib/whatsapp/comandoEquipe";

// Consultas da equipe pelo WhatsApp do consultório (ARCHITECTURE.md §10.23).
// Regras puras, sem Prisma nem rede, testadas em consultaEquipe.test.ts. A IA
// só diz o tipo da pergunta, o nome citado e a data; quem acha a paciente, lê
// o banco (só leitura) e escreve a resposta é o código. A orquestração fica
// em src/lib/ia/consultaEquipe.ts.

// LogAuditoria.acao: cada pergunta respondida e cada pedido de ação recusado.
export const LOG_CONSULTA_EQUIPE = "WHATSAPP_CONSULTA_EQUIPE";
export const LOG_PEDIDO_ACAO_EQUIPE = "WHATSAPP_PEDIDO_ACAO_EQUIPE";

// Resposta fixa a pedido de criar/alterar/confirmar/remarcar/cancelar/enviar.
export const TEXTO_PEDIDO_ACAO = "Isso eu ainda não consigo fazer por aqui, o Israel vai cuidar.";

// Consultas que precisam de uma paciente.
export function consultaPorPaciente(tipo: TipoConsulta): boolean {
  return tipo !== "PROXIMA_SESSAO" && tipo !== "AGENDA_DIA";
}

// Filtro antes da IA, somado ao do aviso de sala (podeSerPedidoDeAviso): só
// texto que fala de agenda, sessão, paciente, pacote, confirmação ou de mudar
// algo pode ser pergunta ou pedido. "ok", "kkk", "obrigada", "vou almoçar"
// ficam em silêncio, sem gastar IA.
const PALAVRAS_CONSULTA =
  /\b(proxim\w*|quem|hoje|amanha|ontem|segunda|terca|quarta|quinta|sexta|sabado|domingo|horarios?|horas?|sess(ao|oes)|pacientes?|pacotes?|agenda\w*|link|online|presencial|confirm\w*|desmarc\w*|remarc\w*|reagend\w*|cancel\w*|marc(a|ar|ou|ei|amos)|quant[oa]s?|quando|validade|vale|falta(m)?|avaliac(ao|oes))\b/;

function semAcento(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function podeSerConsultaOuPedido(texto: string): boolean {
  return PALAVRAS_CONSULTA.test(semAcento(texto));
}

// ---------------------------------------------------------------- datas (SP)

function dataISO(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: TIMEZONE });
}

function diaSemana(d: Date): string {
  return d.toLocaleDateString("pt-BR", { weekday: "long", timeZone: TIMEZONE }).toLowerCase();
}

function diaMes(d: Date): string {
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TIMEZONE });
}

function dataCompleta(d: Date): string {
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: TIMEZONE });
}

const DIA_MS = 24 * 60 * 60 * 1000;

// "hoje (segunda-feira, 14/12)", "amanhã (terça-feira, 15/12)" ou
// "quarta-feira, 16/12".
export function descreverDia(d: Date, agora: Date): string {
  const alvo = dataISO(d);
  const base = `${diaSemana(d)}, ${diaMes(d)}`;
  if (alvo === dataISO(agora)) return `hoje (${base})`;
  if (alvo === dataISO(new Date(agora.getTime() + DIA_MS))) return `amanhã (${base})`;
  if (alvo === dataISO(new Date(agora.getTime() - DIA_MS))) return `ontem (${base})`;
  return base;
}

// "hoje (segunda-feira, 14/12) às 15h".
export function descreverQuando(d: Date, agora: Date): string {
  return `${descreverDia(d, agora)} às ${formatarHoraConfirmacaoDia(d)}`;
}

// Calendário curto para a IA converter "amanhã", "na quarta" em data:
// ontem, hoje e os próximos 7 dias, com o dia da semana.
export function blocoCalendario(agora: Date): string {
  const linhas: string[] = [];
  for (let i = -1; i <= 7; i++) {
    const d = new Date(agora.getTime() + i * DIA_MS);
    const rotulo = i === -1 ? "ontem" : i === 0 ? "hoje" : i === 1 ? "amanhã" : "";
    linhas.push(`  - ${dataISO(d)}: ${diaSemana(d)}${rotulo ? ` (${rotulo})` : ""}`);
  }
  return [`- Agora: ${diaSemana(agora)}, ${dataCompleta(agora)}, ${formatarHoraConfirmacaoDia(agora)} (horário de São Paulo)`, "- Calendário:", ...linhas].join(
    "\n"
  );
}

// ---------------------------------------------------------------- paciente citada

export interface PacienteConsulta {
  id: string;
  nome: string;
  statusGeral: string; // ATIVO | CANCELADO | FINALIZADO
}

export type ResolucaoPaciente =
  | { tipo: "UNICA"; paciente: PacienteConsulta }
  | { tipo: "NENHUMA" }
  | { tipo: "VARIAS"; pacientes: PacienteConsulta[] };

function normalizarNome(t: string): string {
  return semAcento(t).replace(/[^a-z0-9]+/g, " ").trim();
}

// Todas as palavras citadas precisam ser palavras inteiras do nome (casaNome).
// Mais de uma paciente = dúvida, a não ser que o citado seja exatamente o
// nome completo de uma delas. Nunca escolhe por conta própria.
export function resolverPaciente(citado: string, pacientes: PacienteConsulta[]): ResolucaoPaciente {
  const achadas = pacientes.filter((p) => casaNome(citado, p.nome));
  if (achadas.length === 0) return { tipo: "NENHUMA" };
  if (achadas.length === 1) return { tipo: "UNICA", paciente: achadas[0] };
  const exatas = achadas.filter((p) => normalizarNome(p.nome) === normalizarNome(citado));
  if (exatas.length === 1) return { tipo: "UNICA", paciente: exatas[0] };
  return { tipo: "VARIAS", pacientes: achadas };
}

const MAX_OPCOES_PACIENTE = 8;

function rotuloStatusPaciente(status: string): string {
  if (status === "FINALIZADO") return " (finalizada)";
  if (status === "CANCELADO") return " (cancelada)";
  return "";
}

export function textoPacienteNaoEncontrada(citado: string): string {
  return `Não encontrei paciente com o nome "${citado}". Pode mandar o nome completo?`;
}

export function textoQualPaciente(citado: string, pacientes: PacienteConsulta[]): string {
  const lista = [...pacientes].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  const mostradas = lista.slice(0, MAX_OPCOES_PACIENTE).map((p) => `• ${p.nome}${rotuloStatusPaciente(p.statusGeral)}`);
  const resto = lista.length - mostradas.length;
  return [
    `Encontrei mais de uma paciente com "${citado}":`,
    ...mostradas,
    ...(resto > 0 ? [`• e mais ${resto}`] : []),
    "Qual delas? Responda com o nome completo.",
  ].join("\n");
}

export function textoSemPacienteCitada(): string {
  return "De qual paciente? Me mande o nome.";
}

// ---------------------------------------------------------------- sessões

export interface SessaoConsulta {
  id: string;
  inicio: Date;
  duracaoMin: number;
  status: string; // AGENDADA | REAGENDADA | REALIZADA | NAO_REALIZADA | CANCELADA
  arquivada: boolean;
  nome: string; // paciente ou mentorado
  mentoria: boolean;
  ehOnline: boolean | null;
  linkMeet: string | null;
  confirmada: boolean;
  confirmacaoEnviadaEm: Date | null;
  confirmacaoResposta: string | null; // "SIM" | "NAO"
}

const A_REALIZAR = new Set(["AGENDADA", "REAGENDADA"]);

// Sem arquivadas nem canceladas, a não ser que a pergunta peça.
export function sessoesVisiveis(sessoes: SessaoConsulta[], incluirCanceladas: boolean): SessaoConsulta[] {
  return sessoes.filter((s) => incluirCanceladas || (!s.arquivada && s.status !== "CANCELADA"));
}

function fim(s: SessaoConsulta): number {
  return s.inicio.getTime() + s.duracaoMin * 60_000;
}

// Próxima sessão a realizar que ainda não terminou (a em andamento conta).
export function proximaSessao(sessoes: SessaoConsulta[], agora: Date): SessaoConsulta | null {
  return (
    sessoes
      .filter((s) => !s.arquivada && A_REALIZAR.has(s.status) && fim(s) > agora.getTime())
      .sort((a, b) => a.inicio.getTime() - b.inicio.getTime())[0] ?? null
  );
}

function modalidade(s: SessaoConsulta): string {
  if (s.ehOnline === true) return "online";
  if (s.ehOnline === false) return "presencial";
  return "sem tipo definido";
}

const ROTULO_STATUS: Record<string, string> = {
  REALIZADA: "realizada",
  NAO_REALIZADA: "não realizada",
  CANCELADA: "cancelada",
};

function marcas(s: SessaoConsulta): string {
  const extras: string[] = [];
  if (s.mentoria) extras.push("mentoria");
  extras.push(modalidade(s));
  if (ROTULO_STATUS[s.status]) extras.push(ROTULO_STATUS[s.status]);
  if (s.arquivada) extras.push("arquivada");
  return `(${extras.join(", ")})${s.confirmada ? " ✅" : ""}`;
}

function emAndamento(s: SessaoConsulta, agora: Date): boolean {
  return s.inicio.getTime() <= agora.getTime() && fim(s) > agora.getTime();
}

// "qual o próximo paciente e qual horário?" — `sessoes`: as próximas a
// realizar da clínica. Mais de uma no mesmo horário: todas.
export function respostaProximaSessao(sessoes: SessaoConsulta[], agora: Date): string {
  const futuras = sessoes
    .filter((s) => !s.arquivada && A_REALIZAR.has(s.status) && s.inicio.getTime() > agora.getTime())
    .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
  if (futuras.length === 0) return "Não há próxima sessão agendada.";
  const primeiro = futuras[0].inicio.getTime();
  const juntas = futuras.filter((s) => s.inicio.getTime() === primeiro);
  const quando = descreverQuando(juntas[0].inicio, agora);
  if (juntas.length === 1) return `Próxima: ${juntas[0].nome}, ${quando} ${marcas(juntas[0])}`;
  return [`Próximas, ${quando}:`, ...juntas.map((s) => `• ${s.nome} ${marcas(s)}`)].join("\n");
}

// "quem eu tenho hoje / amanhã / na quarta?" — `sessoes`: todas do dia.
export function respostaAgendaDia(p: { dia: Date; sessoes: SessaoConsulta[]; agora: Date; incluirCanceladas: boolean }): string {
  const lista = sessoesVisiveis(p.sessoes, p.incluirCanceladas).sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
  const dia = descreverDia(p.dia, p.agora);
  const diaMaiusculo = dia.charAt(0).toUpperCase() + dia.slice(1);
  if (lista.length === 0) return `${diaMaiusculo}: nenhuma sessão.`;
  const titulo = `${diaMaiusculo}: ${lista.length === 1 ? "1 sessão" : `${lista.length} sessões`}`;
  return [titulo, ...lista.map((s) => `• ${formatarHoraConfirmacaoDia(s.inicio)} — ${s.nome} ${marcas(s)}`)].join("\n");
}

// "que horas é a sessão da Fulana?" — `sessoes`: todas da paciente.
export function respostaSessaoPaciente(p: { nome: string; sessoes: SessaoConsulta[]; agora: Date; incluirCanceladas: boolean }): string {
  const { nome, agora } = p;
  const prox = proximaSessao(p.sessoes, agora);
  const linhas: string[] = [];
  if (prox) {
    const agoraTxt = emAndamento(prox, agora) ? " — em andamento" : "";
    linhas.push(`Próxima sessão de ${nome}: ${descreverQuando(prox.inicio, agora)} ${marcas(prox)}${agoraTxt}`);
  } else {
    const ultima = p.sessoes
      .filter((s) => !s.arquivada && s.status !== "CANCELADA" && s.inicio.getTime() <= agora.getTime())
      .sort((a, b) => b.inicio.getTime() - a.inicio.getTime())[0];
    linhas.push(
      ultima
        ? `${nome} não tem sessão agendada. A última foi ${descreverQuando(ultima.inicio, agora)}.`
        : `${nome} não tem sessão agendada.`
    );
  }
  if (p.incluirCanceladas) {
    const canceladas = p.sessoes
      .filter((s) => (s.status === "CANCELADA" || s.arquivada) && s.inicio.getTime() > agora.getTime() - 30 * DIA_MS)
      .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
    linhas.push(
      canceladas.length === 0
        ? "Nenhuma sessão cancelada ou arquivada nos últimos 30 dias."
        : ["Canceladas/arquivadas (últimos 30 dias e futuras):", ...canceladas.map((s) => `• ${descreverQuando(s.inicio, agora)} ${marcas(s)}`)].join("\n")
    );
  }
  return linhas.join("\n");
}

// "é online ou presencial?" / "qual o link da Fulana?"
export function respostaModalidadePaciente(p: { nome: string; sessoes: SessaoConsulta[]; agora: Date }): string {
  const prox = proximaSessao(p.sessoes, p.agora);
  if (!prox) return `${p.nome} não tem sessão agendada.`;
  const quando = descreverQuando(prox.inicio, p.agora);
  if (prox.ehOnline === false) return `A próxima sessão de ${p.nome} (${quando}) é presencial.`;
  if (prox.ehOnline === null) return `A próxima sessão de ${p.nome} (${quando}) está sem tipo definido (online ou presencial).`;
  const link = prox.linkMeet?.trim();
  return link
    ? `A próxima sessão de ${p.nome} (${quando}) é online. Link: ${link}`
    : `A próxima sessão de ${p.nome} (${quando}) é online, mas está sem link cadastrado.`;
}

// "a Fulana confirmou?"
export function respostaConfirmacaoPaciente(p: { nome: string; sessoes: SessaoConsulta[]; agora: Date }): string {
  const prox = proximaSessao(p.sessoes, p.agora);
  if (!prox) return `${p.nome} não tem sessão agendada.`;
  const quando = descreverQuando(prox.inicio, p.agora);
  if (prox.confirmada) return `Sim ✅ ${p.nome} confirmou a sessão de ${quando}.`;
  if (prox.confirmacaoResposta === "NAO") return `Não: ${p.nome} respondeu que precisa remarcar a sessão de ${quando}.`;
  if (prox.confirmacaoEnviadaEm) {
    return `Ainda não. A confirmação da sessão de ${quando} foi enviada ${descreverQuando(prox.confirmacaoEnviadaEm, p.agora)} e ${p.nome} não respondeu.`;
  }
  return `Ainda não. A sessão de ${p.nome} (${quando}) não está confirmada, e a confirmação ainda não foi enviada.`;
}

// ---------------------------------------------------------------- pacote

export interface ResumoPacoteConsulta {
  tipo: string;
  feitas: number;
  total: number;
  restantes: number;
  validaAte: Date | null;
  ativo: boolean;
}

// "quantas sessões a Fulana ainda tem?" / "até quando vale o pacote dela?"
// (resumoPacotePaciente do Funil: o mesmo pacote de referência).
export function respostaPacotePaciente(p: { nome: string; pacote: ResumoPacoteConsulta | null; agora: Date }): string {
  const { nome, pacote, agora } = p;
  if (!pacote) return `${nome} não tem pacote cadastrado.`;
  const linhas = [
    `${nome} — pacote ${pacote.tipo}${pacote.ativo ? "" : " (encerrado)"}: ${pacote.feitas} de ${pacote.total} sessões feitas, ${
      pacote.restantes === 1 ? "falta 1 sessão" : `faltam ${pacote.restantes} sessões`
    }.`,
  ];
  if (pacote.validaAte) {
    const vencido = pacote.validaAte.getTime() <= agora.getTime();
    linhas.push(`${vencido ? "Validade vencida em" : "Validade até"} ${dataCompleta(pacote.validaAte)}.`);
  } else {
    linhas.push("Esse pacote não tem validade por data.");
  }
  return linhas.join(" ");
}

// ---------------------------------------------------------------- aviso do pedido de ação

// Aviso à equipe (WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO), no formato que
// parametrosModeloAviso entende.
export function textoAvisoPedidoAcao(telefoneEquipe: string, pedido: string): string {
  return ["⚠️ Pedido da equipe pelo WhatsApp do consultório", "Nome: equipe", `Telefone: ${telefoneEquipe}`, `Pedido: ${pedido}`].join("\n");
}
