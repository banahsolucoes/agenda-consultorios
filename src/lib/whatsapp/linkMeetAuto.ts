import { componentesSP, criarDataSP, formatarDataCurtaSP, formatarHoraSP } from "@/lib/timezone";
import { prepararTemplateMeet, primeiroNome, renderizarTemplateMensagem } from "@/lib/templatesMensagem";

// Link do Meet automático depois do SIM da confirmação do dia (ARCHITECTURE.md
// §10.18). Arquivo sem Prisma e sem rede de propósito: só regras puras,
// testadas em linkMeetAuto.test.ts. Banco + envio ficam em
// linkMeetAutoEnvio.ts.

const MINUTO_MS = 60 * 1000;
const HORA_MS = 60 * MINUTO_MS;

export const HORA_ENVIO_LINK_MEET = 8; // 08:00 em SP, no dia da sessão

// O cron (/api/cron/whatsapp-lembrete-30min) roda a cada 5 min: o envio
// previsto pode sair até ~5 min depois. Para 08:00 valer, a janela precisa
// seguir aberta até 08:00 + esta margem.
export const MARGEM_CRON_LINK_MEET_MS = 15 * MINUTO_MS;

// WHATSAPP_LINK_MEET_AUTO_ATIVO: só "true" liga (ausente = desligado).
export function linkMeetAutoAtivo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_LINK_MEET_AUTO_ATIVO === "true";
}

export type PlanoEnvioLinkMeet =
  | { quando: "agora" }
  | { quando: "agendado"; em: Date; regra: "8h" | "janela_menos_1h" };

// Quando mandar o link, decidido no SIM:
// 1. 08:00 (SP) do dia da sessão, se for depois de agora, antes do início e
//    com a janela ainda aberta nesse horário (com a margem do cron);
// 2. senão, janelaAbertaAte − 1h, se for depois de agora e antes do início;
// 3. senão, logo após as mensagens do SIM.
export function calcularEnvioLinkMeet(p: {
  agora: Date;
  inicio: Date;
  janelaAbertaAte: Date | null;
}): PlanoEnvioLinkMeet {
  const agora = p.agora.getTime();
  const inicio = p.inicio.getTime();
  const janela = p.janelaAbertaAte?.getTime() ?? null;

  const c = componentesSP(p.inicio);
  const oitoHoras = criarDataSP(c.ano, c.mes, c.dia, HORA_ENVIO_LINK_MEET, 0, 0);
  const t8 = oitoHoras.getTime();
  if (t8 > agora && t8 < inicio && janela !== null && t8 + MARGEM_CRON_LINK_MEET_MS <= janela) {
    return { quando: "agendado", em: oitoHoras, regra: "8h" };
  }
  if (janela !== null) {
    const umaHoraAntes = janela - HORA_MS;
    if (umaHoraAntes > agora && umaHoraAntes < inicio) {
      return { quando: "agendado", em: new Date(umaHoraAntes), regra: "janela_menos_1h" };
    }
  }
  return { quando: "agora" };
}

// Texto do link do dia (Clinica.templateMeet). Mesmo texto do cron antigo
// (whatsapp-lembretes) e dos botões de copiar-colar: {nome} {data} {hora}
// {link} {numero} {total}.
export function montarTextoLinkMeetDia(
  templateMeet: string,
  s: {
    nomePaciente: string;
    inicio: Date;
    linkMeet: string;
    numeroSessao: number | null;
    totalPacote: number | null;
    ehAtendimentoUnico: boolean;
  }
): string {
  const temPacote = s.numeroSessao != null && s.totalPacote != null;
  const template = prepararTemplateMeet(templateMeet, { temPacote, ehAtendimentoUnico: s.ehAtendimentoUnico });
  return renderizarTemplateMensagem(template, {
    nome: primeiroNome(s.nomePaciente),
    data: formatarDataCurtaSP(s.inicio),
    hora: formatarHoraSP(s.inicio),
    link: s.linkMeet,
    ...(temPacote ? { numero: String(s.numeroSessao), total: String(s.totalPacote) } : {}),
  });
}

export interface SessaoLinkMeet {
  status: string;
  arquivada: boolean;
  confirmada: boolean;
  inicio: Date;
  linkMeet: string | null;
  linkMeetEnvioPrevistoEm: Date | null;
  linkMeetEnviadoEm: Date | null;
}

// Reconferência antes de enviar (cron ou envio imediato). null = pode enviar.
// A janela é conferida à parte (precisa da conversa).
export function motivoNaoEnviarLinkMeet(s: SessaoLinkMeet, agora: Date): string | null {
  if (s.linkMeetEnviadoEm) return "já enviado";
  if (!s.linkMeetEnvioPrevistoEm) return "sem envio previsto";
  if (s.status !== "AGENDADA" || s.arquivada) return `sessão não está mais agendada (${s.status})`;
  if (!s.confirmada) return "sessão não está mais confirmada";
  if (!s.linkMeet) return "sessão sem link do Meet";
  if (s.inicio.getTime() <= agora.getTime()) return "a sessão já começou";
  // Início puxado para antes do envio previsto sem passar por
  // camposAoMudarInicio (que zera o previsto): não é mais o mesmo início.
  if (s.linkMeetEnvioPrevistoEm.getTime() > s.inicio.getTime()) return "o início da sessão mudou";
  return null;
}

export function janelaAberta(janelaAbertaAte: Date | null, agora: Date): boolean {
  return !!janelaAbertaAte && janelaAbertaAte.getTime() > agora.getTime();
}
