import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { codigoReuniaoMeet, modalidadeSessao } from "@/lib/whatsapp/lembrete30min";

// Aviso "sessão começando", 2 minutos antes da sessão ONLINE confirmada, pelo
// número do consultório (ARCHITECTURE.md §10.25). Regras puras, sem Prisma,
// testadas em sessaoComecando.test.ts. A orquestração (banco + envio) fica em
// sessaoComecandoEnvio.ts; o cron é GET /api/cron/whatsapp-sessao-comecando.

// Modelo de Utilidade (pt_BR), sempre usado, com ou sem janela de 24h, para o
// botão aparecer sempre. {{1}} do corpo = primeiro nome; {{1}} do botão URL
// "Entrar na sessão" (https://meet.google.com/{{1}}) = código da reunião.
export const TEMPLATE_SESSAO_COMECANDO = "sessao_comecando";
// Cabeçalho, corpo e botão iguais aos aprovados na Meta (o histórico grava o
// que a paciente vê).
export const CABECALHO_SESSAO_COMECANDO = "Sessão da Fono Pâmela Rachid";
export const BOTAO_SESSAO_COMECANDO = "Acessar a Sessão";
export const TEXTO_MODELO_SESSAO_COMECANDO =
  "Olá, {{1}}! ✨ Sua sessão com a Dra. Pâmela já vai começar. Clique abaixo e aguarde a liberação para entrar na sala. Até já! 💜";
// _v2 (aprovado): SEM cabeçalho, corpo sem nome da profissional e botão
// "Entrar na sessão". Só com WHATSAPP_SESSAO_COMECANDO_V2_ATIVO = "true"
// (ausente = atual).
export const TEMPLATE_SESSAO_COMECANDO_V2 = "sessao_comecando_v2";
export const BOTAO_SESSAO_COMECANDO_V2 = "Entrar na sessão";
export const TEXTO_MODELO_SESSAO_COMECANDO_V2 =
  "Olá, {{1}}! ✨ Sua sessão já vai começar.\n\n👇 Toque agora no botão abaixo para entrar e aguarde: a Dra. vai liberar sua entrada em instantes.\n\nAté já! 💜";

export function modeloSessaoComecandoV2Ativo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_SESSAO_COMECANDO_V2_ATIVO === "true";
}

// MensagemWhatsapp.tipo do aviso: saída automática (TIPOS_SAIDA_AUTOMATICA),
// nunca conta como "equipe escreveu" nem cala a IA.
export const TIPO_MENSAGEM_SESSAO_COMECANDO = "sessao_comecando";
// LogAuditoria.acao da sessão pulada por link (sem link ou fora do padrão).
export const LOG_SESSAO_COMECANDO_SEM_LINK = "WHATSAPP_SESSAO_COMECANDO_SEM_LINK";

const MINUTO_MS = 60 * 1000;
export const JANELA_SESSAO_COMECANDO_INICIO_MIN = 1;
export const JANELA_SESSAO_COMECANDO_FIM_MIN = 3;

// Só "true" liga (ausente = desligado): fica desligado até a Meta aprovar o
// modelo sessao_comecando.
export function sessaoComecandoAtivo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_SESSAO_COMECANDO_ATIVO === "true";
}

// Sessões que começam entre agora+1min e agora+3min (inclusivo). O cron roda a
// cada minuto: cada sessão cai em 2 ou 3 execuções (tolera atraso do
// agendador); o reenvio é evitado por sessaoComecandoEnviadoEm.
export function janelaSessaoComecando(agora: Date): { inicio: Date; fim: Date } {
  return {
    inicio: new Date(agora.getTime() + JANELA_SESSAO_COMECANDO_INICIO_MIN * MINUTO_MS),
    fim: new Date(agora.getTime() + JANELA_SESSAO_COMECANDO_FIM_MIN * MINUTO_MS),
  };
}

export interface AgendamentoSessaoComecando {
  inicio: Date;
  status: string;
  confirmada: boolean;
  arquivada: boolean;
  pacienteId: string | null;
  sessaoComecandoEnviadoEm: Date | null;
  telefonePaciente: string | null;
  tipoSessao: { ehOnline: boolean } | null;
  tipoSessaoPaciente: { ehOnline: boolean } | null;
  linkMeet: string | null;
}

export type MotivoPularSessaoComecando =
  | "fora_da_janela"
  | "nao_agendada"
  | "nao_confirmada"
  | "arquivada"
  | "sem_paciente"
  | "ja_enviado"
  | "telefone_invalido"
  | "nao_online"
  | "sem_link"
  | "link_fora_do_padrao";

// Motivos que vão para o log de auditoria (o resto é rotina do filtro).
export const MOTIVOS_LINK: ReadonlySet<MotivoPularSessaoComecando> = new Set(["sem_link", "link_fora_do_padrao"]);

// Mesmo filtro da query (sessaoComecandoEnvio.ts), repetido aqui para teste e
// como segunda checagem. Status só AGENDADA (cancelada e "a remarcar",
// REAGENDADA, ficam de fora, como no aviso de 30 min); sem paciente = reunião
// de mentoria. Online pelo tipo da sessão, ou do paciente se a sessão não
// tiver tipo.
export function motivoPularSessaoComecando(
  ag: AgendamentoSessaoComecando,
  agora: Date
): MotivoPularSessaoComecando | null {
  const { inicio, fim } = janelaSessaoComecando(agora);
  if (ag.inicio.getTime() < inicio.getTime() || ag.inicio.getTime() > fim.getTime()) return "fora_da_janela";
  if (ag.status !== "AGENDADA") return "nao_agendada";
  if (!ag.confirmada) return "nao_confirmada";
  if (ag.arquivada) return "arquivada";
  if (!ag.pacienteId) return "sem_paciente";
  if (ag.sessaoComecandoEnviadoEm) return "ja_enviado";
  if (!ag.telefonePaciente || !normalizarTelefoneE164(ag.telefonePaciente)) return "telefone_invalido";
  if (modalidadeSessao(ag.tipoSessao, ag.tipoSessaoPaciente) !== "ONLINE") return "nao_online";
  if (!ag.linkMeet?.trim()) return "sem_link";
  if (!codigoReuniaoMeet(ag.linkMeet)) return "link_fora_do_padrao";
  return null;
}

export interface PlanoSessaoComecando {
  nomeTemplate: string;
  parametros: [string];
  sufixoBotaoUrl: string;
  texto: string; // gravado no histórico
}

// Sempre o modelo (nunca texto livre). Só chamar com motivoPular... === null.
export function planejarSessaoComecando(primeiroNome: string, linkMeet: string, v2 = false): PlanoSessaoComecando {
  const codigo = codigoReuniaoMeet(linkMeet);
  if (!codigo) throw new Error("link do Meet fora do padrão");
  const corpo = (v2 ? TEXTO_MODELO_SESSAO_COMECANDO_V2 : TEXTO_MODELO_SESSAO_COMECANDO).replace("{{1}}", primeiroNome);
  return {
    nomeTemplate: v2 ? TEMPLATE_SESSAO_COMECANDO_V2 : TEMPLATE_SESSAO_COMECANDO,
    parametros: [primeiroNome],
    sufixoBotaoUrl: codigo,
    texto: v2
      ? `${corpo}\n[botão ${BOTAO_SESSAO_COMECANDO_V2}: ${linkMeet.trim()}]`
      : `*${CABECALHO_SESSAO_COMECANDO}*\n${corpo}\n[botão ${BOTAO_SESSAO_COMECANDO}: ${linkMeet.trim()}]`,
  };
}
