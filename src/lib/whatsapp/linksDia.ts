import { formatarDataCurtaSP, formatarHoraSP } from "@/lib/timezone";
import { chaveTelefoneFunil } from "@/lib/funil";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { codigoReuniaoMeet, modalidadeSessao } from "@/lib/whatsapp/lembrete30min";
import { montarTextoLinkMeetDia } from "@/lib/whatsapp/linkMeetAuto";

// Enviar links do dia em lote (ARCHITECTURE.md §10.19). Arquivo sem Prisma e
// sem rede de propósito: só regras puras, testadas em linksDia.test.ts. Banco
// + envio ficam em linksDiaEnvio.ts.

// Modelo da Meta para janela fechada (pt_BR, Utilidade). Botão de URL
// dinâmica índice 0: https://meet.google.com/{{1}}.
export const TEMPLATE_LINK_SESSAO_DIA = "link_sessao_dia";
// Sem a frase do botão no meio e com a linha do botão no fim (mesmo botão).
// Só com WHATSAPP_LINK_SESSAO_DIA_V2_ATIVO = "true" (ausente = modelo atual).
export const TEMPLATE_LINK_SESSAO_DIA_V2 = "link_sessao_dia_v2";

// Corpo do modelo, idêntico ao cadastrado na Meta. Também é o texto gravado
// no histórico (preenchido).
const TEXTO_MODELO_LINK_SESSAO_DIA =
  "Olá, {{1}}!!! 💜\nEsse será o link para a sua sessão no dia *{{2}}*, às *{{3}}*.\n🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.\nSessão {{4}}\nQualquer coisa, estamos por aqui.\n\nDai 🥰";

const TEXTO_MODELO_LINK_SESSAO_DIA_V2 =
  "Olá, {{1}}!!! 💜\nEsse será o link para a sua sessão no dia *{{2}}*, às *{{3}}*.\nSessão {{4}}\nQualquer coisa, estamos por aqui.\n\nDai 🥰\n\n👇 Toque no botão abaixo para acessar.";

export function modeloLinkSessaoDiaV2Ativo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_LINK_SESSAO_DIA_V2_ATIVO === "true";
}

// WHATSAPP_LINK_MEET_MODELO_ATIVO: só "true" usa o modelo (ausente =
// desligado até a Meta aprovar). Desligada, janela fechada vira "pulada".
export function modeloLinkSessaoDiaAtivo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_LINK_MEET_MODELO_ATIVO === "true";
}

export const MOTIVO_JA_RECEBEU = "já recebeu o link";
export const MOTIVO_JANELA_FECHADA_MODELO_INATIVO = "janela fechada (modelo aguardando aprovação)";
export const MOTIVO_LINK_FORA_DO_PADRAO = "janela fechada e link fora do padrão https://meet.google.com/...";

export interface SessaoLinksDia {
  status: string;
  arquivada: boolean;
  confirmada: boolean;
  inicio: Date;
  pacienteId: string | null;
  telefonePaciente: string | null;
  linkMeet: string | null;
  linkMeetEnviadoEm: Date | null;
  tipoSessao: { ehOnline: boolean } | null;
  tipoSessaoPaciente: { ehOnline: boolean } | null;
}

// Motivo de pular, ou null se a sessão recebe o link (a via, livre ou modelo,
// é decidida à parte com a janela). Online = mesma regra do aviso de 30 min
// (TipoSessao.ehOnline do agendamento; sem tipo, o do paciente).
export function motivoPularLinksDia(s: SessaoLinksDia, agora: Date): string | null {
  if (!s.pacienteId) return "mentoria (sem paciente)";
  if (s.status === "CANCELADA") return "cancelada";
  if (s.status !== "AGENDADA") return `status ${s.status}`;
  if (s.arquivada) return "arquivada";
  if (s.linkMeetEnviadoEm) return MOTIVO_JA_RECEBEU;
  const modalidade = modalidadeSessao(s.tipoSessao, s.tipoSessaoPaciente);
  if (modalidade === "PRESENCIAL") return "presencial";
  if (!modalidade) return "modalidade indefinida (sem tipo de sessão)";
  if (!s.linkMeet?.trim()) return "sem link do Meet";
  if (!s.confirmada) return "não confirmada";
  if (s.inicio.getTime() <= agora.getTime()) return "a sessão já começou";
  const tel = s.telefonePaciente?.trim();
  if (!tel) return "sem telefone";
  if (!normalizarTelefoneE164(tel)) return "telefone inválido";
  return null;
}

// {{4}} do modelo, na mesma lógica da linha "Sessão {numero}/{total}" do
// templateMeet (prepararTemplateMeet): avaliação → "de avaliação"; com
// pacote → "3/4". Sem pacote o templateMeet tira a linha, mas no modelo ela é
// fixa e a Meta não aceita parâmetro vazio: vira "confirmada" (a seleção só
// pega sessão confirmada).
export function rotuloSessaoModelo(s: {
  numeroSessao: number | null;
  totalPacote: number | null;
  ehAtendimentoUnico: boolean;
}): string {
  if (s.ehAtendimentoUnico) return "de avaliação";
  if (s.numeroSessao != null && s.totalPacote != null) return `${s.numeroSessao}/${s.totalPacote}`;
  return "confirmada";
}

export function parametrosModeloLinkSessaoDia(p: {
  primeiroNome: string;
  inicio: Date;
  numeroSessao: number | null;
  totalPacote: number | null;
  ehAtendimentoUnico: boolean;
}): [string, string, string, string] {
  return [p.primeiroNome, formatarDataCurtaSP(p.inicio), formatarHoraSP(p.inicio), rotuloSessaoModelo(p)];
}

// Texto do histórico para o modelo: o corpo preenchido + o destino do botão.
export function textoModeloLinkSessaoDia(parametros: string[], linkMeet: string, v2 = false): string {
  const modelo = v2 ? TEXTO_MODELO_LINK_SESSAO_DIA_V2 : TEXTO_MODELO_LINK_SESSAO_DIA;
  const corpo = parametros.reduce((t, valor, i) => t.split(`{{${i + 1}}}`).join(valor), modelo);
  return `${corpo}\n\n[Botão: ${linkMeet.trim()}]`;
}

export interface DadosTextoLinksDia {
  nomePaciente: string;
  primeiroNome: string;
  inicio: Date;
  linkMeet: string;
  numeroSessao: number | null;
  totalPacote: number | null;
  ehAtendimentoUnico: boolean;
}

export type PlanoLinksDia =
  | { via: "livre"; texto: string }
  | { via: "modelo"; template: string; parametros: [string, string, string, string]; sufixoBotaoUrl: string; texto: string }
  | { via: "pular"; motivo: string };

// Janela de 24h aberta → texto livre com Clinica.templateMeet (mesmo texto do
// envio automático das 8h); fechada → modelo link_sessao_dia, só com a trava
// ligada e link no padrão do Meet.
export function planejarEnvioLinksDia(p: {
  janelaAbertaAte: Date | null;
  agora: Date;
  modeloAtivo: boolean;
  modeloV2Ativo?: boolean;
  templateMeet: string;
  dados: DadosTextoLinksDia;
}): PlanoLinksDia {
  const { dados } = p;
  if (p.janelaAbertaAte && p.janelaAbertaAte.getTime() > p.agora.getTime()) {
    return { via: "livre", texto: montarTextoLinkMeetDia(p.templateMeet, dados) };
  }
  const codigo = codigoReuniaoMeet(dados.linkMeet);
  if (!codigo) return { via: "pular", motivo: MOTIVO_LINK_FORA_DO_PADRAO };
  if (!p.modeloAtivo) return { via: "pular", motivo: MOTIVO_JANELA_FECHADA_MODELO_INATIVO };
  const parametros = parametrosModeloLinkSessaoDia(dados);
  const v2 = p.modeloV2Ativo ?? false;
  return {
    via: "modelo",
    template: v2 ? TEMPLATE_LINK_SESSAO_DIA_V2 : TEMPLATE_LINK_SESSAO_DIA,
    parametros,
    sufixoBotaoUrl: codigo,
    texto: textoModeloLinkSessaoDia(parametros, dados.linkMeet, v2),
  };
}

// Conversa de janela aberta do telefone do paciente (a de janela mais longa),
// pela chave do Funil, que ignora o 9º dígito: mesma busca do aviso de 30 min
// (janelaDoTelefone), devolvendo também a conversa.
export function conversaJanelaAberta<T extends { telefone: string; janelaAbertaAte: Date | null }>(
  telefonePaciente: string,
  conversas: T[],
  agora: Date
): T | null {
  const alvo = chaveTelefoneFunil(telefonePaciente);
  if (!alvo) return null;
  let melhor: T | null = null;
  for (const c of conversas) {
    if (!c.janelaAbertaAte || c.janelaAbertaAte.getTime() <= agora.getTime()) continue;
    if (chaveTelefoneFunil(c.telefone) !== alvo) continue;
    if (!melhor || c.janelaAbertaAte.getTime() > melhor.janelaAbertaAte!.getTime()) melhor = c;
  }
  return melhor;
}
