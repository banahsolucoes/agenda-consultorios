import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { chaveTelefoneFunil } from "@/lib/funil";
import { ehNumeroTesteLead } from "@/lib/whatsapp/canal";

// Aviso de 30 minutos antes da sessão, pelo número do consultório
// (ARCHITECTURE.md §10.16). Arquivo sem Prisma de propósito: só regras puras,
// testadas em lembrete30min.test.ts. A orquestração (banco + envio) fica em
// lembrete30minEnvio.ts.

// CanalWhatsApp do consultório (Coexistência, §10.15). O aviso sai sempre por
// ele, nunca pelo número da agenda (envs WHATSAPP_*).
export const PHONE_NUMBER_ID_CONSULTORIO = "104795336055685";

// MensagemWhatsapp.tipo das mensagens deste aviso (livre ou modelo). Também é
// o que a trava do modo LEAD procura para ficar calada (§10.15, regra 2).
export const TIPO_MENSAGEM_LEMBRETE_30MIN = "lembrete_30min";

export const TEMPLATE_LEMBRETE_30MIN_ONLINE = "lembrete_sessao_online";
export const TEMPLATE_LEMBRETE_30MIN_PRESENCIAL = "lembrete_sessao_presencial";
// Variante do online com botão de URL dinâmica "Entrar na sessão"
// (https://meet.google.com/{{1}}, {{1}} = código da reunião). Só é usada com
// WHATSAPP_LEMBRETE_30MIN_MODELO_LINK = "true" e um linkMeet no padrão.
export const TEMPLATE_LEMBRETE_30MIN_ONLINE_LINK = "lembrete_sessao_online_link";
export const PREFIXO_LINK_MEET = "https://meet.google.com/";
// _v2: mesmo corpo, linha do botão no fim (mesmos botões). Cada um só com a
// sua variável = "true" (ausente = modelo atual, até a Meta aprovar).
export const TEMPLATE_LEMBRETE_30MIN_ONLINE_LINK_V2 = "lembrete_sessao_online_link_v2";
export const TEMPLATE_LEMBRETE_30MIN_PRESENCIAL_V2 = "lembrete_sessao_presencial_v2";
export const LINHA_BOTAO_ACESSAR = "👇 Toque no botão abaixo para acessar.";
export const LINHA_BOTAO_COMO_CHEGAR = "👇 Toque no botão abaixo para ver como chegar.";

// Link do endereço, só na versão em mensagem livre do presencial. No modelo
// aprovado ele já vem no botão URL estático.
export const LINK_ENDERECO_PRESENCIAL = "https://share.google/AyYlKXu6Y0A9V4jk5";

const MINUTO_MS = 60 * 1000;
export const JANELA_LEMBRETE_30MIN_INICIO_MIN = 20;
export const JANELA_LEMBRETE_30MIN_FIM_MIN = 35;

export type Modalidade = "ONLINE" | "PRESENCIAL";

// Textos idênticos aos modelos aprovados na Meta ({{1}} = primeiro nome,
// {{2}} = HH:mm em São Paulo). A versão livre usa o mesmo texto.
const TEXTO_ONLINE =
  "Oiê, {{1}}! 💜\nEstamos passando para lembrar que daqui a pouquinho começa a sua sessão com a Dra. Pâmela.\n🕐 *Horário: {{2}}*\n\nPara você aproveitar ao máximo, preparamos um checklist rapidinho ✅\n• 🔇 Separe um lugar silencioso, sem interrupções\n• 📶 Confira se a internet está boa\n• 🎧 Se tiver, use um fone de ouvido\n• 💧 Deixe uma aguinha por perto\n• ⌚ Fique a postos 5 minutos antes, para não perder nenhum minutinho\n\nEstaremos te esperando. Tenha uma excelente sessão! ✨";

const LINHA_FINAL_ONLINE = "\n\nEstaremos te esperando. Tenha uma excelente sessão! ✨";

// Corpo do modelo lembrete_sessao_online_link: o online com a linha do botão
// antes do fechamento. Também é o texto gravado no histórico.
const TEXTO_ONLINE_MODELO_LINK = TEXTO_ONLINE.replace(
  LINHA_FINAL_ONLINE,
  `\n\n🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.${LINHA_FINAL_ONLINE}`
);

const TEXTO_PRESENCIAL =
  "Oiê, {{1}}! 💜\nEstamos passando para lembrar que daqui a pouquinho começa a sua sessão presencial com a Dra. Pâmela.\n🕐 *Horário: {{2}}*\n\n📍 *Avenida Sagitário, 138 – Sala 504 – Torre City – Alpha Square Mall*\n\nPedimos que chegue com *15 minutos de antecedência*, porque o prédio tem estacionamento e portaria 😉\n\nEstaremos te esperando. Tenha uma excelente sessão! ✨";

// Travas por env. ATIVO: só "true" liga (ausente = desligado). SOMENTE_TESTE:
// só "false" libera para todos (ausente = só números de teste).
export function flagsLembrete30min(env: Record<string, string | undefined>): {
  ativo: boolean;
  somenteTeste: boolean;
} {
  return {
    ativo: env.WHATSAPP_LEMBRETE_30MIN_ATIVO === "true",
    somenteTeste: env.WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE !== "false",
  };
}

// Modelo com botão do Meet: só "true" liga (ausente = modelo antigo). Fica
// desligado até a Meta aprovar lembrete_sessao_online_link.
export function modeloLinkLembrete30minAtivo(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_LEMBRETE_30MIN_MODELO_LINK === "true";
}

export function modelosV2Lembrete30min(env: Record<string, string | undefined>): {
  onlineLinkV2: boolean;
  presencialV2: boolean;
} {
  return {
    onlineLinkV2: env.WHATSAPP_LEMBRETE_30MIN_ONLINE_LINK_V2_ATIVO === "true",
    presencialV2: env.WHATSAPP_LEMBRETE_30MIN_PRESENCIAL_V2_ATIVO === "true",
  };
}

// Código da reunião de um link https://meet.google.com/<código> (sem query
// string nem fragmento). Outro formato (ou vazio) → null.
export function codigoReuniaoMeet(linkMeet: string | null | undefined): string | null {
  const link = linkMeet?.trim();
  if (!link || !link.startsWith(PREFIXO_LINK_MEET)) return null;
  const codigo = link.slice(PREFIXO_LINK_MEET.length).split(/[?#]/)[0].replace(/\/+$/, "");
  if (!codigo || codigo.includes("/")) return null;
  return codigo;
}

// Sessões que começam entre agora+20min e agora+35min (limites inclusivos).
// O cron roda a cada 10 min; com 15 min de largura, cada sessão cai em uma ou
// duas execuções, o que tolera até ~5 min de atraso do agendador. Reenvio na
// segunda execução é evitado por lembrete30EnviadoEm.
export function janelaLembrete30min(agora: Date): { inicio: Date; fim: Date } {
  return {
    inicio: new Date(agora.getTime() + JANELA_LEMBRETE_30MIN_INICIO_MIN * MINUTO_MS),
    fim: new Date(agora.getTime() + JANELA_LEMBRETE_30MIN_FIM_MIN * MINUTO_MS),
  };
}

export interface AgendamentoLembrete30min {
  inicio: Date;
  status: string;
  confirmada: boolean;
  arquivada: boolean;
  pacienteId: string | null;
  lembrete30EnviadoEm: Date | null;
  telefonePaciente: string | null;
}

export type MotivoInelegivel =
  | "fora_da_janela"
  | "nao_agendada"
  | "nao_confirmada"
  | "arquivada"
  | "sem_paciente"
  | "ja_enviado"
  | "telefone_invalido";

// Mesmo filtro da query do banco (lembrete30minEnvio.ts), repetido aqui para
// teste e como segunda checagem. Só status AGENDADA: CANCELADA e REAGENDADA
// (sessão marcada para remarcar, §10.5) ficam de fora. Sem paciente =
// reunião de mentoria.
export function motivoInelegivelLembrete30min(
  ag: AgendamentoLembrete30min,
  agora: Date
): MotivoInelegivel | null {
  const { inicio, fim } = janelaLembrete30min(agora);
  if (ag.inicio.getTime() < inicio.getTime() || ag.inicio.getTime() > fim.getTime()) return "fora_da_janela";
  if (ag.status !== "AGENDADA") return "nao_agendada";
  if (!ag.confirmada) return "nao_confirmada";
  if (ag.arquivada) return "arquivada";
  if (!ag.pacienteId) return "sem_paciente";
  if (ag.lembrete30EnviadoEm) return "ja_enviado";
  if (!ag.telefonePaciente || !normalizarTelefoneE164(ag.telefonePaciente)) return "telefone_invalido";
  return null;
}

// Modalidade pelo TipoSessao.ehOnline: o do agendamento e, se ele não tiver
// tipo, o do paciente. Sem nenhum dos dois = indefinida (não envia).
export function modalidadeSessao(
  tipoAgendamento: { ehOnline: boolean } | null | undefined,
  tipoPaciente: { ehOnline: boolean } | null | undefined
): Modalidade | null {
  const tipo = tipoAgendamento ?? tipoPaciente;
  if (!tipo) return null;
  return tipo.ehOnline ? "ONLINE" : "PRESENCIAL";
}

// Texto do aviso. `comLinkEndereco` só vale para o presencial (versão livre).
// `linkMeet` só vale para o online (versão livre): entra como bloco próprio
// antes do fechamento.
export function textoLembrete30min(
  modalidade: Modalidade,
  primeiroNome: string,
  hora: string,
  comLinkEndereco: boolean,
  linkMeet?: string | null
): string {
  const base = (modalidade === "ONLINE" ? TEXTO_ONLINE : TEXTO_PRESENCIAL)
    .replace("{{1}}", primeiroNome)
    .replace("{{2}}", hora);
  if (modalidade === "PRESENCIAL" && comLinkEndereco) return `${base}\n\n${LINK_ENDERECO_PRESENCIAL}`;
  const link = linkMeet?.trim();
  if (modalidade === "ONLINE" && link) {
    return base.replace(LINHA_FINAL_ONLINE, `\n\n🔗 *Link da sessão:* ${link}${LINHA_FINAL_ONLINE}`);
  }
  return base;
}

// Texto do modelo lembrete_sessao_online_link (com a linha do botão).
// v2: o texto online com a linha do botão no fim.
export function textoLembrete30minModeloLink(primeiroNome: string, hora: string, v2 = false): string {
  const corpo = v2 ? `${TEXTO_ONLINE}\n\n${LINHA_BOTAO_ACESSAR}` : TEXTO_ONLINE_MODELO_LINK;
  return corpo.replace("{{1}}", primeiroNome).replace("{{2}}", hora);
}

export type PlanoEnvioLembrete30min =
  | { tipo: "livre"; texto: string }
  | {
      tipo: "template";
      nomeTemplate: string;
      parametros: [string, string];
      texto: string;
      // Parâmetro do botão de URL dinâmica (código do Meet), só no modelo
      // lembrete_sessao_online_link.
      sufixoBotaoUrl?: string;
    };

// Janela de 24h aberta no número do consultório → mensagem livre (sem custo);
// fechada → modelo aprovado. `janelaAbertaAte` é a maior janela entre as
// conversas daquele telefone no canal do consultório (null = nunca escreveu).
// Online com `modeloLinkAtivo` e linkMeet no padrão do Meet → modelo com botão.
export function planejarEnvioLembrete30min(params: {
  modalidade: Modalidade;
  primeiroNome: string;
  hora: string;
  janelaAbertaAte: Date | null;
  agora: Date;
  linkMeet?: string | null;
  modeloLinkAtivo?: boolean;
  modelosV2?: { onlineLinkV2: boolean; presencialV2: boolean };
}): PlanoEnvioLembrete30min {
  const { modalidade, primeiroNome, hora, janelaAbertaAte, agora, linkMeet, modeloLinkAtivo } = params;
  const v2 = params.modelosV2 ?? { onlineLinkV2: false, presencialV2: false };
  if (janelaAbertaAte && janelaAbertaAte.getTime() > agora.getTime()) {
    return { tipo: "livre", texto: textoLembrete30min(modalidade, primeiroNome, hora, true, linkMeet) };
  }
  const codigoMeet = modalidade === "ONLINE" && modeloLinkAtivo ? codigoReuniaoMeet(linkMeet) : null;
  if (codigoMeet) {
    return {
      tipo: "template",
      nomeTemplate: v2.onlineLinkV2 ? TEMPLATE_LEMBRETE_30MIN_ONLINE_LINK_V2 : TEMPLATE_LEMBRETE_30MIN_ONLINE_LINK,
      parametros: [primeiroNome, hora],
      texto: textoLembrete30minModeloLink(primeiroNome, hora, v2.onlineLinkV2),
      sufixoBotaoUrl: codigoMeet,
    };
  }
  if (modalidade === "PRESENCIAL" && v2.presencialV2) {
    return {
      tipo: "template",
      nomeTemplate: TEMPLATE_LEMBRETE_30MIN_PRESENCIAL_V2,
      parametros: [primeiroNome, hora],
      texto: `${textoLembrete30min(modalidade, primeiroNome, hora, false)}\n\n${LINHA_BOTAO_COMO_CHEGAR}`,
    };
  }
  return {
    tipo: "template",
    nomeTemplate: modalidade === "ONLINE" ? TEMPLATE_LEMBRETE_30MIN_ONLINE : TEMPLATE_LEMBRETE_30MIN_PRESENCIAL,
    parametros: [primeiroNome, hora],
    texto: textoLembrete30min(modalidade, primeiroNome, hora, false),
  };
}

// Com SOMENTE_TESTE ligado, só números de WHATSAPP_LEAD_TESTE_NUMEROS recebem.
export function destinatarioPermitidoLembrete30min(
  telefone: string,
  somenteTeste: boolean,
  numerosTeste: Set<string>
): boolean {
  return !somenteTeste || ehNumeroTesteLead(telefone, numerosTeste);
}

// Maior janelaAbertaAte entre conversas cujo telefone bate com o do paciente
// pela chave do Funil (o telefone da conversa vem da Meta; o do paciente, do
// cadastro). A chave ignora o 9º dígito do celular BR: o wa_id da Meta às
// vezes vem sem ele.
export function janelaDoTelefone(
  telefonePaciente: string,
  conversas: { telefone: string; janelaAbertaAte: Date | null }[]
): Date | null {
  const alvo = chaveTelefoneFunil(telefonePaciente);
  if (!alvo) return null;
  let maior: Date | null = null;
  for (const c of conversas) {
    if (!c.janelaAbertaAte || chaveTelefoneFunil(c.telefone) !== alvo) continue;
    if (!maior || c.janelaAbertaAte.getTime() > maior.getTime()) maior = c.janelaAbertaAte;
  }
  return maior;
}
