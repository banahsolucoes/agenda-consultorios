import {
  ESTADO_AGUARDANDO_HUMANO,
  MENSAGEM_PASSAGEM_HUMANO,
  MENSAGEM_PASSAGEM_HUMANO_SOBRIA,
  TIPOS_SAIDA_AUTOMATICA,
  ehPromessaSemEntrega,
  semEmojisAlegres,
  truncar,
} from "@/lib/ia/leadRegras";
import { TIMEZONE } from "@/lib/timezone";
import { formatarDataConfirmacaoDia, formatarHoraConfirmacaoDia } from "@/lib/whatsapp/confirmacaoDia";

// Regras puras da IA do modo PACIENTE (ARCHITECTURE.md §10.22): quem vai para
// o modo, quando a IA fica calada, bloco de dados, saída do modelo e travas.
// Sem Prisma nem rede, testadas em pacienteRegras.test.ts.

// Frase de retorno quando a conversa passa para a equipe: a mesma do lead
// ("Vamos verificar aqui e já te retornamos 😊"), no plural e sem citar a equipe.
export const FRASE_ENCAMINHAR = MENSAGEM_PASSAGEM_HUMANO;
// Mesma frase quando a resposta acolhe luto, doença ou outra situação triste.
export const FRASE_ENCAMINHAR_SOBRIA = MENSAGEM_PASSAGEM_HUMANO_SOBRIA;
// No máximo 2 balões por resposta (era 3 até 2026-12-21, §10.33).
export const MAX_MENSAGENS_PACIENTE = 2;
const MAX_CARACTERES_TEXTO = 4096;

// ---------------------------------------------------------------- flags e roteamento

// WHATSAPP_IA_PACIENTE_ATIVA precisa ser "true" (ausente = desligada) e o kill
// switch geral WHATSAPP_IA_ATIVA não pode ser "false".
export function iaPacienteHabilitada(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_IA_ATIVA !== "false" && env.WHATSAPP_IA_PACIENTE_ATIVA === "true";
}

// Só "false" libera para todos os pacientes; ausente = só números de
// WHATSAPP_LEAD_TESTE_NUMEROS.
export function somenteTestePaciente(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_IA_PACIENTE_SOMENTE_TESTE !== "false";
}

// Mensagem no número do consultório de alguém com cadastro de paciente ATIVO.
// "PACIENTE": IA do modo paciente. "FLUXO_ATUAL": segue o fluxo de sempre
// (paciente cadastrado fica sem resposta; número de teste vai para o lead).
// Com a IA paciente ligada, paciente ativo vai sempre para o modo paciente,
// inclusive número de teste; com "somente teste", os demais ficam no fluxo
// atual (sem resposta). Paciente cancelado/finalizado segue o fluxo atual.
export function decidirModoPaciente(p: {
  pacienteAtivo: boolean;
  iaHabilitada: boolean;
  somenteTeste: boolean;
  ehNumeroTeste: boolean;
}): "PACIENTE" | "FLUXO_ATUAL" {
  if (!p.pacienteAtivo || !p.iaHabilitada) return "FLUXO_ATUAL";
  if (p.somenteTeste && !p.ehNumeroTeste) return "FLUXO_ATUAL";
  return "PACIENTE";
}

// ---------------------------------------------------------------- quando ficar calada

export interface MensagemConversa {
  id?: string;
  direcao: string;
  respondidaPorIa?: boolean;
  tipo?: string;
  criadoEm: Date;
}

function ehSaidaHumana(m: MensagemConversa): boolean {
  return m.direcao === "saida" && !m.respondidaPorIa && !TIPOS_SAIDA_AUTOMATICA.has(m.tipo ?? "");
}

// A IA passou para humano e a equipe ainda não escreveu depois disso. O estado
// aguardando_humano sozinho não basta: no consultório qualquer mensagem da
// equipe pelo celular (eco) deixa a conversa nesse estado para sempre.
export function handoffPendente(estado: string, mensagens: MensagemConversa[]): boolean {
  if (estado !== ESTADO_AGUARDANDO_HUMANO) return false;
  let ultimaIa = -1;
  let ultimaHumana = -1;
  mensagens.forEach((m, i) => {
    if (m.direcao === "saida" && m.respondidaPorIa) ultimaIa = i;
    if (ehSaidaHumana(m)) ultimaHumana = i;
  });
  return ultimaIa >= 0 && ultimaIa > ultimaHumana;
}

export type MotivoNaoResponderPaciente =
  | "ia_desligada"
  | "rajada"
  | "humano_recente"
  | "aguardando_equipe"
  | "janela_fechada"
  | null;

export function motivoNaoResponderPaciente(p: {
  iaHabilitada: boolean;
  mensagemId: string;
  ultimaEntradaId: string | null;
  humanoRecente: boolean;
  handoffPendente: boolean;
  janelaAberta: boolean;
}): MotivoNaoResponderPaciente {
  if (!p.iaHabilitada) return "ia_desligada";
  if (p.ultimaEntradaId !== p.mensagemId) return "rajada";
  if (p.humanoRecente) return "humano_recente";
  if (p.handoffPendente) return "aguardando_equipe";
  if (!p.janelaAberta) return "janela_fechada";
  return null;
}

// ---------------------------------------------------------------- bloco de dados

export interface DadosPaciente {
  agora: Date;
  nome: string;
  proximaSessao: { inicio: Date; ehOnline: boolean | null; linkMeet: string | null } | null;
  pacote: { tipo: string; feitas: number; total: number; restantes: number; validaAte: Date | null; ativo: boolean } | null;
}

function diaSP(d: Date): string {
  return d.toLocaleDateString("pt-BR", { timeZone: TIMEZONE });
}

export function montarContextoPaciente(d: DadosPaciente): string {
  const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit" }).format(d.agora);
  const linhas = [
    "## Dados do paciente (enviados pela plataforma)",
    `- Data de hoje (São Paulo): ${formatarDataConfirmacaoDia(d.agora)}`,
    `- Horário atual (São Paulo): ${hora}`,
    `- Nome: ${d.nome}`,
  ];

  const s = d.proximaSessao;
  if (s) {
    const modalidade = s.ehOnline === null ? "não informado" : s.ehOnline ? "online" : "presencial";
    linhas.push(
      `- Próxima sessão: ${formatarDataConfirmacaoDia(s.inicio)}, às ${formatarHoraConfirmacaoDia(s.inicio)}`,
      `- A próxima sessão é hoje: ${diaSP(s.inicio) === diaSP(d.agora) ? "sim" : "não"}`,
      `- Modalidade: ${modalidade}`,
      `- Link do Google Meet: ${s.linkMeet?.trim() || "ainda não cadastrado"}`
    );
  } else {
    linhas.push("- Próxima sessão: nenhuma sessão marcada no sistema");
  }

  const p = d.pacote;
  if (p) {
    linhas.push(
      `- Pacote: ${p.tipo}${p.ativo ? "" : " (não está ativo)"}`,
      `- Sessões feitas: ${p.feitas} de ${p.total}`,
      `- Sessões que faltam: ${p.restantes}`,
      `- Validade do pacote: ${p.validaAte ? `até ${diaSP(p.validaAte)}` : "sem prazo de validade"}`
    );
  } else {
    linhas.push("- Pacote: nenhum pacote no sistema");
  }

  linhas.push(
    "",
    "## Formato da resposta",
    "Responda só no formato estruturado pedido:",
    `- \`mensagens\`: até ${MAX_MENSAGENS_PACIENTE} textos, enviados nesta ordem. Lista vazia = não responder.`,
    `- \`passarParaHumano\`: { resumo } quando passar a conversa para a equipe (a mensagem "${FRASE_ENCAMINHAR}" deve estar em \`mensagens\`), senão null.`,
    `- \`acolhimentoTriste\`: true quando a primeira mensagem acolhe luto, doença ou outra situação triste (então nenhum emoji alegre na resposta, e a frase de retorno vira "${FRASE_ENCAMINHAR_SOBRIA}"), senão false.`
  );
  return linhas.join("\n");
}

// ---------------------------------------------------------------- saída do modelo

export interface SaidaPaciente {
  mensagens: string[];
  passarParaHumano: { resumo: string } | null;
  // true quando a resposta acolhe luto, doença ou outra situação triste: a
  // plataforma tira os emojis alegres de todas as mensagens (§10.27).
  acolhimentoTriste?: boolean;
}

export const SAIDA_PACIENTE_SCHEMA = {
  type: "object",
  properties: {
    mensagens: {
      type: "array",
      description: "De 0 a 2 mensagens curtas, enviadas nesta ordem. Vazia = não responder.",
      items: { type: "string" },
    },
    passarParaHumano: {
      anyOf: [
        {
          type: "object",
          properties: { resumo: { type: "string" } },
          required: ["resumo"],
          additionalProperties: false,
        },
        { type: "null" },
      ],
    },
    acolhimentoTriste: {
      type: "boolean",
      description:
        "true quando a primeira mensagem acolhe luto (morte de alguém, mesmo que antiga), doença ou outra situação triste que a pessoa contou. Nesse caso, nenhum emoji alegre na resposta.",
    },
  },
  required: ["mensagens", "passarParaHumano", "acolhimentoTriste"],
  additionalProperties: false,
} as const;

// Valida e normaliza (string JSON ou objeto). null = estrutura inválida.
export function normalizarSaidaPaciente(bruto: unknown): SaidaPaciente | null {
  let dado: unknown = bruto;
  if (typeof bruto === "string") {
    try {
      dado = JSON.parse(bruto);
    } catch {
      return null;
    }
  }
  if (!dado || typeof dado !== "object" || Array.isArray(dado)) return null;
  const obj = dado as Record<string, unknown>;
  if (!Array.isArray(obj.mensagens)) return null;

  let passarParaHumano: SaidaPaciente["passarParaHumano"] = null;
  if (obj.passarParaHumano !== null && obj.passarParaHumano !== undefined) {
    const p = obj.passarParaHumano as Record<string, unknown>;
    if (typeof p !== "object" || typeof p.resumo !== "string") return null;
    passarParaHumano = { resumo: p.resumo.trim() };
  }

  const mensagens: string[] = [];
  for (const m of obj.mensagens) {
    if (typeof m !== "string") return null;
    const texto = m.trim();
    if (texto) mensagens.push(truncar(texto, MAX_CARACTERES_TEXTO));
    if (mensagens.length === 10) break;
  }
  // Mais de 2: a última fica e as anteriores viram uma só (nada se perde).
  if (mensagens.length > MAX_MENSAGENS_PACIENTE) {
    mensagens.splice(0, mensagens.length - 1, truncar(mensagens.slice(0, -1).join("\n\n"), MAX_CARACTERES_TEXTO));
  }
  return { mensagens, passarParaHumano, acolhimentoTriste: obj.acolhimentoTriste === true };
}

// Acolhimento triste (§10.27): sem emoji alegre em nenhuma mensagem, inclusive
// na frase de encaminhar (que troca o 😊 por 🙏). Aplicar depois das travas,
// que podem inserir FRASE_ENCAMINHAR.
export function saidaPacienteSemEmojisAlegres(saida: SaidaPaciente): SaidaPaciente {
  if (!saida.acolhimentoTriste) return saida;
  const fixas = { [FRASE_ENCAMINHAR]: FRASE_ENCAMINHAR_SOBRIA };
  const mensagens = saida.mensagens.map((m) => semEmojisAlegres(m, fixas)).filter(Boolean);
  return { ...saida, mensagens };
}

// ---------------------------------------------------------------- travas

// Valor em dinheiro: a IA nunca fala preço para paciente.
const PADRAO_VALOR = /R\$\s*\d|\b\d+(?:[.,]\d+)?\s*reais\b/i;
// Afirmação de que a sessão mudou: a IA nunca confirma, marca ou muda sessão.
const PADRAO_MUDOU_SESSAO =
  /\b(est[aá]|foi|fica|ficou|ficaram|foram|est[aã]o)\s+(confirmad|remarcad|cancelad|desmarcad|agendad|marcad|reagendad)/i;

function semAcento(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function contemFraseEncaminhar(texto: string): boolean {
  return semAcento(texto).includes(semAcento("Vamos verificar aqui e já te retornamos"));
}

// "Vou encaminhar para a equipe" (frase antiga) ou qualquer variação que cite
// a equipe para a paciente vira a frase de retorno.
const PADRAO_ENCAMINHAR_EQUIPE = /\bencaminh\w*\b.*\bequipe\b/i;

// Travas aplicadas depois do modelo, antes de enviar. Devolve a saída final e
// o motivo da correção (para log), ou motivo null se nada mudou.
export function aplicarTravasPaciente(saida: SaidaPaciente): { saida: SaidaPaciente; motivo: string | null } {
  if (saida.mensagens.some((m) => PADRAO_ENCAMINHAR_EQUIPE.test(m))) {
    const mensagens = saida.mensagens.map((m) => (PADRAO_ENCAMINHAR_EQUIPE.test(m) ? FRASE_ENCAMINHAR : m));
    const corrigida = aplicarTravasPaciente({ ...saida, mensagens });
    return { saida: corrigida.saida, motivo: corrigida.motivo ?? "citou encaminhar para a equipe" };
  }
  const bloqueado = (motivo: string) => ({
    saida: {
      mensagens: [FRASE_ENCAMINHAR],
      passarParaHumano: { resumo: `${saida.passarParaHumano?.resumo ?? "Pedido do paciente"} (resposta da IA bloqueada: ${motivo})` },
      acolhimentoTriste: saida.acolhimentoTriste,
    },
    motivo,
  });

  if (saida.mensagens.some((m) => PADRAO_VALOR.test(m))) return bloqueado("citou valor");
  if (saida.mensagens.some((m) => PADRAO_MUDOU_SESSAO.test(m))) return bloqueado("afirmou mudança de sessão");

  const ultima = saida.mensagens[saida.mensagens.length - 1];
  if (!saida.passarParaHumano && ultima && !contemFraseEncaminhar(ultima) && ehPromessaSemEntrega(ultima)) {
    return {
      saida: {
        ...saida,
        mensagens: [...saida.mensagens.slice(0, -1), FRASE_ENCAMINHAR],
        passarParaHumano: { resumo: `A IA não respondeu a mensagem do paciente (promessa sem entrega: "${ultima}"). Responder a pessoa.` },
      },
      motivo: "promessa sem entrega",
    };
  }

  // Encaminhamento sem a frase, ou frase sem encaminhamento.
  const temFrase = saida.mensagens.some(contemFraseEncaminhar);
  if (saida.passarParaHumano && !temFrase) {
    const mensagens =
      saida.mensagens.length >= MAX_MENSAGENS_PACIENTE
        ? [...saida.mensagens.slice(0, MAX_MENSAGENS_PACIENTE - 1), FRASE_ENCAMINHAR]
        : [...saida.mensagens, FRASE_ENCAMINHAR];
    return { saida: { ...saida, mensagens }, motivo: "encaminhamento sem a frase" };
  }
  if (!saida.passarParaHumano && temFrase) {
    return {
      saida: { ...saida, passarParaHumano: { resumo: "A IA disse que ia verificar e retornar. Responder a pessoa." } },
      motivo: "frase de encaminhamento sem a passagem",
    };
  }
  return { saida, motivo: null };
}
