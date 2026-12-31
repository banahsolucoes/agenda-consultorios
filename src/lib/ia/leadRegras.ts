import { TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD } from "@/lib/whatsapp/leadsPlanilha";
import { ESTADO_REAGENDAMENTO, TIPOS_MENSAGEM_CONFIRMACAO_DIA } from "@/lib/whatsapp/confirmacaoDia";
import { TIPO_MENSAGEM_LEMBRETE_30MIN } from "@/lib/whatsapp/lembrete30min";
import { TIPO_MENSAGEM_AVISO_ATRASO, TIPO_MENSAGEM_AVISO_SALA } from "@/lib/whatsapp/comandoEquipe";
import { TIPO_MENSAGEM_SESSAO_COMECANDO } from "@/lib/whatsapp/sessaoComecando";
import type { AlunoDoCurso } from "@/lib/whatsapp/alunosCurso";
import { TIPO_MENSAGEM_AVISO_GRAVACAO } from "@/lib/whatsapp/avisoGravacao";

// Regras puras da IA do modo LEAD (ARCHITECTURE.md §10.14): validação da
// saída do modelo, decisão de chamar ou não a IA, contagem de respostas e
// montagem do histórico. Sem Prisma nem rede, para testar sem dependências.

// Balões separados, uma ideia por balão, com "digitando" entre eles
// (2026-12-21, §10.34; de manhã eram no máximo 2, §10.33). Teto de 6 textos
// (+ o PDF) por resposta, para caber no maxDuration; acima disso as excedentes
// são juntadas (limitarMensagensLead), sem perder texto.
export const MAX_MENSAGENS_POR_RESPOSTA = 6;
const MAX_MENSAGENS_LIDAS = 10; // quantas o normalizador lê antes de juntar
export const MAX_BOTOES_POR_MENSAGEM = 3;
export const MAX_CARACTERES_BOTAO = 20;
export const MAX_CARACTERES_CORPO_BOTOES = 1024; // limite da Meta p/ body de interactive
export const MAX_CARACTERES_TEXTO = 4096; // limite da Meta p/ text.body
export const MAX_RESPOSTAS_IA_POR_CONVERSA = 40;
export const HISTORICO_MAX_MENSAGENS = 30;
// Espera curta da rajada: hoje só no modo REAGENDAMENTO da confirmação do dia
// (§10.18). As IAs lead e paciente usam esperaRespostaMs (§10.33).
export const ESPERA_RAJADA_MS = 4000;

// Espera antes de responder (2026-12-21, §10.33): a pessoa costuma mandar
// várias mensagens seguidas. WHATSAPP_IA_ESPERA_SEGUNDOS (padrão 25, aceita
// fração, ex.: "0.5"), limitada a 60 s para caber no maxDuration do webhook.
export const ESPERA_RESPOSTA_PADRAO_SEGUNDOS = 25;
export const ESPERA_RESPOSTA_MAX_SEGUNDOS = 60;
export function esperaRespostaMs(env: Record<string, string | undefined>): number {
  const bruto = env.WHATSAPP_IA_ESPERA_SEGUNDOS?.trim().replace(",", ".");
  const segundos = bruto ? Number(bruto) : NaN;
  const valido = Number.isFinite(segundos) && segundos >= 0 ? segundos : ESPERA_RESPOSTA_PADRAO_SEGUNDOS;
  return Math.round(Math.min(valido, ESPERA_RESPOSTA_MAX_SEGUNDOS) * 1000);
}

// Entradas gravadas que nunca disparam resposta da IA nem entram no histórico
// enviado a ela: mensagem apagada pela pessoa ("revoke") e o registro antigo
// de edição ("edit", gravado até 2026-12-21; hoje a edição só atualiza o texto
// da mensagem original, §10.33) e reação com emoji ("reaction", §10.36).
export const TIPOS_ENTRADA_SEM_RESPOSTA = new Set<string>(["edit", "revoke", "reaction"]);
export function entradaDisparaResposta(m: { direcao: string; tipo?: string | null }): boolean {
  return m.direcao === "entrada" && !TIPOS_ENTRADA_SEM_RESPOSTA.has(m.tipo ?? "");
}
export const RESUMO_LIMITE_IA = "limite de mensagens da IA";

// "digitando..." antes de cada envio: tempo proporcional ao texto.
export const DIGITACAO_MS_POR_CARACTERE = 45;
export const DIGITACAO_MIN_MS = 2000;
export const DIGITACAO_MAX_MS = 7000;
export const DIGITACAO_DOCUMENTO_MS = 3000;

// Estados em que a IA do modo LEAD não responde mais.
export const ESTADO_AGUARDANDO_HUMANO = "aguardando_humano";
export const ESTADO_ENCERRADA = "fechada"; // estado já existente no inbox ("Fechada")

export interface MensagemLead {
  texto: string;
  botoes: string[];
}

// Assunto da resposta (§10.36). Fora de AVALIACAO, a plataforma tira o que é do
// roteiro da avaliação (protegerAssunto, cursoMentoriaRegras.ts).
export const ASSUNTOS_LEAD = ["AVALIACAO", "CURSO", "MENTORIA", "ALUNO", "REEMBOLSO"] as const;
export type AssuntoLead = (typeof ASSUNTOS_LEAD)[number];

export interface SaidaLead {
  assunto?: AssuntoLead; // ausente = AVALIACAO
  mensagens: MensagemLead[];
  // Quantas mensagens saem antes do PDF do mídia kit (0..mensagens.length);
  // null = sem mídia kit nesta resposta.
  posicaoMidiaKit: number | null;
  passarParaHumano: { resumo: string } | null;
  encerrar: boolean;
  // true quando a resposta acolhe luto, doença ou outra situação triste: a
  // plataforma tira os emojis alegres de todas as mensagens (§10.27).
  acolhimentoTriste?: boolean;
}

// Schema enviado ao modelo (output_config json_schema). A validação de
// verdade é normalizarSaidaLead: o schema não garante limites de tamanho.
export const SAIDA_LEAD_SCHEMA = {
  type: "object",
  properties: {
    assunto: {
      type: "string",
      enum: ASSUNTOS_LEAD,
      description:
        "Assunto desta resposta: AVALIACAO (atendimento individual, sessões ou queixa de voz; também quando ainda não dá para saber), CURSO (quer saber do curso Voz Exponencial), MENTORIA (FonoElite), ALUNO (já comprou o curso), REEMBOLSO (pede reembolso ou cancelamento do curso; reembolso do plano de saúde é AVALIACAO).",
    },
    mensagens: {
      type: "array",
      description: "De 0 a 6 mensagens, enviadas nesta ordem, cada uma num balão: uma ideia por mensagem. Cada uma curta (até 3 ou 4 linhas), exceto os textos fixos. A mensagem com botões é sempre a última.",
      items: {
        type: "object",
        properties: {
          texto: { type: "string" },
          botoes: {
            type: "array",
            description: "Até 3 botões de resposta rápida, cada um com no máximo 20 caracteres. Vazio se não houver.",
            items: { type: "string" },
          },
          enviarMidiaKitDepois: {
            type: "boolean",
            description:
              "true só na mensagem logo antes do PDF do mídia kit (ação ENVIAR_MIDIA_KIT). O PDF é enviado logo depois desta mensagem, com a legenda \"Esse é o material de apresentação da Dra. Pâmela Rachid.\". No máximo uma mensagem por resposta e uma vez por conversa.",
          },
        },
        required: ["texto", "botoes"],
        additionalProperties: false,
      },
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
    encerrar: { type: "boolean" },
    acolhimentoTriste: {
      type: "boolean",
      description:
        "true quando a primeira mensagem acolhe luto (morte de alguém, mesmo que antiga), doença ou outra situação triste que a pessoa contou. Nesse caso, nenhum emoji alegre na resposta.",
    },
  },
  required: ["assunto", "mensagens", "passarParaHumano", "encerrar", "acolhimentoTriste"],
  additionalProperties: false,
} as const;

// Corta por caractere visível (code point), sem partir emoji ao meio.
export function truncar(texto: string, max: number): string {
  const chars = Array.from(texto);
  return chars.length <= max ? texto : chars.slice(0, max).join("");
}

// Valida e normaliza a saída bruta do modelo (string JSON ou objeto). Devolve
// null se a estrutura for inválida: quem chama loga e não envia nada.
// Normalizações: no máximo 6 mensagens (limitarMensagensLead) e 3 botões por mensagem; botões
// aparados, sem vazios, sem repetidos e cortados em 20 caracteres; textos
// vazios descartados; texto cortado no limite da Meta.
// Mídia kit: o PDF sai logo depois da primeira mensagem (mantida) marcada com
// enviarMidiaKitDepois. Sem marca válida, mas com o enviarMidiaKit antigo de
// topo (ou com a marca numa mensagem descartada), sai antes da última.
export function normalizarSaidaLead(bruto: unknown): SaidaLead | null {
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
  if (obj.enviarMidiaKit !== undefined && typeof obj.enviarMidiaKit !== "boolean") return null;
  if (typeof obj.encerrar !== "boolean") return null;

  let passarParaHumano: SaidaLead["passarParaHumano"] = null;
  if (obj.passarParaHumano !== null && obj.passarParaHumano !== undefined) {
    const p = obj.passarParaHumano as Record<string, unknown>;
    if (typeof p !== "object" || typeof p.resumo !== "string") return null;
    passarParaHumano = { resumo: p.resumo.trim() };
  }

  const mensagens: MensagemLead[] = [];
  let posicaoMidiaKit: number | null = null;
  // Olha todas as mensagens (inclusive as que serão cortadas) para não perder
  // o pedido de mídia kit feito numa mensagem descartada.
  const midiaKitPedido =
    obj.enviarMidiaKit === true ||
    obj.mensagens.some(
      (item) => Boolean(item) && typeof item === "object" && (item as Record<string, unknown>).enviarMidiaKitDepois === true
    );
  for (const item of obj.mensagens) {
    if (!item || typeof item !== "object") return null;
    const m = item as Record<string, unknown>;
    if (typeof m.texto !== "string") return null;
    if (m.botoes !== undefined && m.botoes !== null && !Array.isArray(m.botoes)) return null;
    if (m.enviarMidiaKitDepois !== undefined && typeof m.enviarMidiaKitDepois !== "boolean") return null;

    const botoes: string[] = [];
    for (const b of (m.botoes as unknown[] | undefined) ?? []) {
      if (typeof b !== "string") return null;
      const titulo = truncar(b.trim(), MAX_CARACTERES_BOTAO).trim();
      if (titulo && !botoes.includes(titulo)) botoes.push(titulo);
      if (botoes.length === MAX_BOTOES_POR_MENSAGEM) break;
    }

    const texto = m.texto.trim();
    if (!texto) continue;
    const limite = botoes.length > 0 ? MAX_CARACTERES_CORPO_BOTOES : MAX_CARACTERES_TEXTO;
    mensagens.push({ texto: truncar(texto, limite), botoes });
    if (m.enviarMidiaKitDepois === true && posicaoMidiaKit === null) posicaoMidiaKit = mensagens.length;
    if (mensagens.length === MAX_MENSAGENS_LIDAS) break;
  }

  if (midiaKitPedido && posicaoMidiaKit === null) {
    posicaoMidiaKit = Math.max(mensagens.length - 1, 0); // antes da última
  }

  const limitado = limitarMensagensLead(mensagens, posicaoMidiaKit);
  return {
    assunto: ASSUNTOS_LEAD.find((a) => a === obj.assunto) ?? "AVALIACAO",
    mensagens: limitado.mensagens,
    posicaoMidiaKit: limitado.posicaoMidiaKit,
    passarParaHumano,
    encerrar: obj.encerrar,
    acolhimentoTriste: obj.acolhimentoTriste === true,
  };
}

// Mais de MAX_MENSAGENS_POR_RESPOSTA, sem perder texto. Preferência: a
// primeira fica sozinha (pode ser o acolhimento, que não leva elogio da Dra.)
// e as seguintes viram uma só, com os botões da última, se couber no limite
// da Meta (1024 com botões, 4096 sem). Se não couber (ex.: textos fixos das
// etapas 8 a 13), a última (a pergunta, com os botões) fica sozinha e as
// anteriores viram uma. Mídia kit: no começo continua no começo, no fim
// continua no fim, no meio vai para logo antes da segunda mensagem.
export function limitarMensagensLead(
  mensagens: MensagemLead[],
  posicaoMidiaKit: number | null
): { mensagens: MensagemLead[]; posicaoMidiaKit: number | null } {
  if (mensagens.length <= MAX_MENSAGENS_POR_RESPOSTA) return { mensagens, posicaoMidiaKit };
  const juntar = (lista: MensagemLead[]) => lista.map((m) => m.texto).join("\n\n");
  const ultima = mensagens[mensagens.length - 1];
  const restoJunto = juntar(mensagens.slice(1));
  const limite = ultima.botoes.length > 0 ? MAX_CARACTERES_CORPO_BOTOES : MAX_CARACTERES_TEXTO;
  const resultado =
    Array.from(restoJunto).length <= limite
      ? [mensagens[0], { texto: restoJunto, botoes: ultima.botoes }]
      : [{ texto: truncar(juntar(mensagens.slice(0, -1)), MAX_CARACTERES_TEXTO), botoes: [] }, ultima];
  let posicao = posicaoMidiaKit;
  if (posicao !== null) posicao = posicao === 0 ? 0 : posicao >= mensagens.length ? 2 : 1;
  return { mensagens: resultado, posicaoMidiaKit: posicao };
}

// ---------------------------------------------------------------------------
// Repetição (2026-12-21, §10.33): a IA não repete frase que a conversa já tem,
// e a apresentação da Dra. ("Ela é uma profissional renomada...") e o mídia kit
// saem uma vez só por conversa.

export const LEGENDA_MIDIA_KIT = "Esse é o material de apresentação da Dra. Pâmela Rachid.";
const MIN_CARACTERES_FRASE_REPETIDA = 40;

// Chave de comparação: sem acento, sem emoji/pontuação, minúsculas, espaços únicos.
export function chaveFrase(frase: string): string {
  return semAcento(frase)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Fim de frase: espaço depois de . ! ? … (e dos emojis logo depois dele),
// menos depois de abreviação ("Dra.", "Dr.", "Sra.", "Prof.").
const FIM_DE_FRASE =
  /(?<!\b(?:Dra?|Sra?|Prof)\.)(?<=[.!?…](?:\s*\p{Extended_Pictographic}\uFE0F?)*)\s+(?=[^\s\p{Extended_Pictographic}])/u;

export function frasesDaLinha(linha: string): string[] {
  return linha.split(FIM_DE_FRASE);
}

function frasesDe(texto: string): string[] {
  return texto
    .split("\n")
    .flatMap(frasesDaLinha)
    .map((f) => f.trim())
    .filter(Boolean);
}

// Texto fixo do roteiro (lista com "•" ou 3+ parágrafos): não é recortado por
// frase, para não sobrar pedaço solto. Não repetir esses textos fica com o prompt.
function pareceTextoFixo(texto: string): boolean {
  return /^\s*•/m.test(texto) || texto.split(/\n\s*\n/).length >= 3;
}

function ehFraseDeRetorno(frase: string): boolean {
  return /\bja te (retornamos|passamos)\b/.test(semAcento(frase));
}

const PADRAO_MATERIAL_APRESENTACAO = /material de apresentacao/;

// Tira das mensagens as frases (40+ caracteres, que não são pergunta nem a
// frase de retorno) que já saíram na conversa; mensagem que fica vazia some.
// Mídia kit já enviado na conversa → sem PDF. Com PDF nesta resposta, a frase
// "Esse é o material de apresentação..." sai como legenda dele, então some do
// texto. Devolve também as frases removidas, para log.
export function removerRepeticoesLead(
  saida: SaidaLead,
  conversa: { textosEnviados: string[]; midiaKitJaEnviado: boolean }
): { saida: SaidaLead; removidas: string[] } {
  const jaDitas = new Set(
    conversa.textosEnviados.flatMap(frasesDe).map(chaveFrase).filter((c) => c.length >= MIN_CARACTERES_FRASE_REPETIDA)
  );
  const jaDitasLinhas = new Set(conversa.textosEnviados.flatMap((t) => t.split("\n")).map(chaveFrase));
  const posicaoPedida = conversa.midiaKitJaEnviado ? null : saida.posicaoMidiaKit;
  const removidas: string[] = [];
  const mensagens: MensagemLead[] = [];
  let posicaoMidiaKit = posicaoPedida;

  saida.mensagens.forEach((m, i) => {
    let texto = m.texto;
    if (pareceTextoFixo(texto)) {
      // Texto fixo (ex.: Especial de Natal, já enviado na 1ª resposta) não é
      // recortado: sai inteiro, ou some inteiro se todas as linhas dele já
      // saíram na conversa.
      const linhas = texto.split("\n").map(chaveFrase).filter((c) => c.length >= 3);
      if (linhas.length > 0 && linhas.every((c) => jaDitasLinhas.has(c))) {
        removidas.push(texto.split("\n")[0].trim());
        texto = "";
      }
    } else {
      const linhas = texto.split("\n").map((linha) => {
        const frases = frasesDaLinha(linha);
        const ficam = frases.filter((f) => {
          const chave = chaveFrase(f);
          const materialRepetido =
            PADRAO_MATERIAL_APRESENTACAO.test(chave) && (conversa.midiaKitJaEnviado || posicaoPedida !== null);
          const repetida =
            chave.length >= MIN_CARACTERES_FRASE_REPETIDA &&
            jaDitas.has(chave) &&
            !f.trim().endsWith("?") &&
            !ehFraseDeRetorno(f);
          if (materialRepetido || repetida) {
            removidas.push(f.trim());
            return false;
          }
          return true;
        });
        return ficam.join(" ").trim();
      });
      texto = linhas
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
    if (!texto) {
      // Mensagem inteira repetida: some, e o mídia kit continua no mesmo lugar.
      if (posicaoMidiaKit !== null && i < posicaoPedida!) posicaoMidiaKit--;
      return;
    }
    mensagens.push({ texto, botoes: m.botoes });
  });

  if (removidas.length === 0 && posicaoMidiaKit === saida.posicaoMidiaKit) return { saida, removidas };
  return { saida: { ...saida, mensagens, posicaoMidiaKit }, removidas };
}

// ---------------------------------------------------------------------------
// Acolhimento triste (§10.27): quando a resposta acolhe luto, doença ou outra
// situação triste, nenhuma mensagem dela leva emoji alegre, nem as frases
// fixas que a plataforma insere. 🙏 pode.

export const EMOJIS_ALEGRES =
  /(?:😊|😄|😃|😀|😁|😆|😂|🤣|🙂|☺|😉|😍|🥰|😘|🤩|🥳|😎|🤗|🎉|🎊|🎁|🎄|🎅|✨|🌟|⭐|🙌|👏|❤|♥|🧡|💛|💚|💙|💜|💖|💕|💗|💓|💞|😻)\uFE0F?/gu;

export const MENSAGEM_PASSAGEM_HUMANO_SOBRIA = "Vamos verificar aqui e já te retornamos 🙏";

// Tira os emojis alegres e arruma os espaços que sobram. As frases fixas de
// retorno trocam o 😊 por 🙏.
export function semEmojisAlegres(texto: string, frasesFixas: Record<string, string> = {}): string {
  const fixa = frasesFixas[texto.trim()];
  if (fixa) return fixa;
  return texto
    .replace(EMOJIS_ALEGRES, "")
    .split("\n")
    .map((linha) => linha.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,!?:;])/g, "$1").trim())
    .join("\n")
    .trim();
}

export function saidaLeadSemEmojisAlegres(saida: SaidaLead): SaidaLead {
  if (!saida.acolhimentoTriste) return saida;
  const fixas = { [MENSAGEM_PASSAGEM_HUMANO]: MENSAGEM_PASSAGEM_HUMANO_SOBRIA };
  const mensagens: MensagemLead[] = [];
  let posicaoMidiaKit = saida.posicaoMidiaKit;
  saida.mensagens.forEach((m, i) => {
    const texto = semEmojisAlegres(m.texto, fixas);
    if (!texto) {
      // Mensagem que era só emoji: some, e o mídia kit continua no mesmo lugar.
      if (posicaoMidiaKit !== null && i < saida.posicaoMidiaKit!) posicaoMidiaKit--;
      return;
    }
    const botoes = m.botoes.map((b) => semEmojisAlegres(b)).filter((b, j, todos) => b && todos.indexOf(b) === j);
    mensagens.push({ texto, botoes });
  });
  return { ...saida, mensagens, posicaoMidiaKit };
}

// ---------------------------------------------------------------------------
// Promessa sem entrega (2026-12-10): a IA respondeu "Claro! Já te passo tudo
// isso 😊" e não mandou mais nada, sem passar para humano. Regra: a resposta
// nunca pode terminar numa promessa ("já te passo", "vou verificar"...) sem a
// informação e sem a passagem para humano. Quando isso acontece, a plataforma
// troca a última mensagem pelo aviso de retorno e passa para humano (o que
// notifica WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO).

// Frase única de retorno, para lead e paciente (pacienteRegras.FRASE_ENCAMINHAR):
// sempre no plural ("nós") e sem citar a equipe.
export const MENSAGEM_PASSAGEM_HUMANO = "Vamos verificar aqui e já te retornamos 😊";

// Sem acento e em minúsculas, para comparar com os padrões abaixo.
function semAcento(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

const PADROES_PROMESSA = [
  /\bja (te |lhe |vos )?(passo|passamos|envio|enviamos|mando|mandamos|retorno|retornamos|volto|voltamos|respondo|respondemos)\b/,
  /\b(vou|vamos|irei|iremos) (verificar|confirmar|checar|conferir|ver isso|ver aqui|levantar|consultar)\b/,
  /\bestamos (verificando|confirmando|checando|conferindo)\b/,
  /\b(um|so um) (momento|instante|minutinho)\b/,
  /\baguarde (um|so um|uns|alguns) /,
  /\bem (breve|instantes) (te )?(retorno|retornamos|envio|enviamos|passo|passamos)\b/,
];

export function ehPromessaSemEntrega(texto: string): boolean {
  const t = semAcento(texto).trim();
  if (!t || t.endsWith("?")) return false; // termina em pergunta: a conversa segue
  return PADROES_PROMESSA.some((p) => p.test(t));
}

// Garante que a resposta não termina numa promessa vazia nem sai vazia sem
// ação. Devolve a saída (corrigida ou não) e o motivo da correção, para log.
export function garantirEntregaOuPassagem(saida: SaidaLead): { saida: SaidaLead; motivo: string | null } {
  if (saida.passarParaHumano || saida.encerrar) return { saida, motivo: null };

  const ultima = saida.mensagens[saida.mensagens.length - 1];
  let motivo: string | null = null;
  if (!ultima) motivo = "resposta vazia";
  else if (ultima.botoes.length === 0 && ehPromessaSemEntrega(ultima.texto)) motivo = `promessa sem entrega: "${ultima.texto}"`;
  if (!motivo) return { saida, motivo: null };

  // A última mensagem vira o aviso de retorno (a não ser que já seja um).
  const jaAvisaRetorno = ultima && /\bretorn/.test(semAcento(ultima.texto));
  const mensagens = jaAvisaRetorno
    ? saida.mensagens
    : [...saida.mensagens.slice(0, -1), { texto: MENSAGEM_PASSAGEM_HUMANO, botoes: [] }];
  return {
    saida: {
      ...saida,
      mensagens,
      posicaoMidiaKit: saida.posicaoMidiaKit === null ? null : Math.min(saida.posicaoMidiaKit, mensagens.length),
      passarParaHumano: {
        resumo: `A IA não respondeu a última mensagem do lead (${motivo}). Responder a pessoa.`,
      },
    },
    motivo,
  };
}

export type Envio =
  | { tipo: "livre"; texto: string }
  | { tipo: "botoes"; texto: string; botoes: string[] }
  | { tipo: "documento" };

// Ordem final dos envios de uma resposta, com o mídia kit na posição certa.
// O PDF nunca sai depois do convite com botões (§10.34): se a posição pedida
// fica depois da última mensagem com botões, vai para logo antes dela.
export function planejarEnvios(saida: SaidaLead): Envio[] {
  const envios: Envio[] = saida.mensagens.map((m) =>
    m.botoes.length > 0 ? { tipo: "botoes", texto: m.texto, botoes: m.botoes } : { tipo: "livre", texto: m.texto }
  );
  if (saida.posicaoMidiaKit !== null) {
    const ultimaComBotoes = saida.mensagens.map((m) => m.botoes.length > 0).lastIndexOf(true);
    let posicao = Math.min(saida.posicaoMidiaKit, envios.length);
    if (ultimaComBotoes >= 0 && posicao > ultimaComBotoes) posicao = ultimaComBotoes;
    envios.splice(posicao, 0, { tipo: "documento" });
  }
  return envios;
}

// "digitando..." do lead (§10.34): pausa antes de cada balão entre o mínimo e
// o máximo de WHATSAPP_IA_DIGITANDO_SEGUNDOS ("min-max", padrão "2-6"; cada
// valor entre 1 e 8 s, para caber no maxDuration).
export const DIGITANDO_LEAD_PADRAO = { minMs: 2000, maxMs: 6000 };
export function faixaDigitandoLeadMs(env: Record<string, string | undefined>): { minMs: number; maxMs: number } {
  const m = env.WHATSAPP_IA_DIGITANDO_SEGUNDOS?.trim().replace(/,/g, ".").match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
  if (!m) return DIGITANDO_LEAD_PADRAO;
  const limitar = (s: number) => Math.round(Math.min(8, Math.max(1, s)) * 1000);
  const [minMs, maxMs] = [limitar(Number(m[1])), limitar(Number(m[2]))];
  return minMs <= maxMs ? { minMs, maxMs } : DIGITANDO_LEAD_PADRAO;
}

// Tempo de "digitando..." antes de um envio: 45 ms por caractere, entre o
// mínimo e o máximo da faixa (padrão 2 s a 7 s, que é o do modo paciente);
// documento, 3 s fixos (dentro da faixa).
export function tempoDigitacaoMs(envio: Envio, faixa = { minMs: DIGITACAO_MIN_MS, maxMs: DIGITACAO_MAX_MS }): number {
  if (envio.tipo === "documento") return Math.min(faixa.maxMs, Math.max(faixa.minMs, DIGITACAO_DOCUMENTO_MS));
  const ms = Array.from(envio.texto).length * DIGITACAO_MS_POR_CARACTERE;
  return Math.min(faixa.maxMs, Math.max(faixa.minMs, ms));
}

// ---------------------------------------------------------------------------
// Ajustes de texto do lead (§10.34), aplicados depois do modelo.

// Nunca abrir com "Entendi" / "Entendi que" / "Entendi perfeitamente": a
// palavra sai e a frase continua ("Entendi que você tem rouquidão" → "Você tem
// rouquidão"). Vale também depois do nome ("Israel, entendi que…" → "Israel, você…").
const ABERTURA_ENTENDI = /^(\s*(?:[\p{L}]+,\s*)?)entendi\b(?:\s+perfeitamente)?(?:\s+que\b)?[\s,.!:;—–-]*/iu;
export function semAberturaEntendi(saida: SaidaLead): SaidaLead {
  let mudou = false;
  const mensagens = saida.mensagens.map((m) => {
    const r = m.texto.match(ABERTURA_ENTENDI);
    if (!r) return m;
    mudou = true;
    const prefixo = r[1];
    let resto = m.texto.slice(r[0].length);
    resto = prefixo ? resto : resto.charAt(0).toUpperCase() + resto.slice(1);
    return { ...m, texto: `${prefixo}${resto}`.trim() };
  });
  if (!mudou) return saida;
  // Mensagem que era só "Entendi." some; o mídia kit continua no mesmo lugar.
  let posicaoMidiaKit = saida.posicaoMidiaKit;
  const finais: MensagemLead[] = [];
  mensagens.forEach((m, i) => {
    if (m.texto) finais.push(m);
    else if (posicaoMidiaKit !== null && i < saida.posicaoMidiaKit!) posicaoMidiaKit--;
  });
  return { ...saida, mensagens: finais, posicaoMidiaKit };
}

// Especial de Natal: vale até 23/12/2026 (fim do dia em São Paulo). Depois
// disso, mensagem com o texto da promoção não sai, mesmo que o modelo mande.
export const FIM_PROMOCAO_NATAL_SP = "2026-12-23";
const PADRAO_PROMOCAO_NATAL = /especial de natal/i;
export function promocaoNatalVigente(agora: Date): boolean {
  const diaSP = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora); // AAAA-MM-DD
  return diaSP <= FIM_PROMOCAO_NATAL_SP;
}
export function contemPromocaoNatal(texto: string): boolean {
  return PADRAO_PROMOCAO_NATAL.test(texto);
}

// Texto de dentro de um bloco fixo do prompt ("### <título>" seguido do bloco
// entre crases), para a plataforma usar o mesmo texto que a IA usaria.
export function textoFixoDoPrompt(prompt: string, titulo: string): string | null {
  const inicio = prompt.indexOf(`### ${titulo}`);
  if (inicio < 0) return null;
  // Aceita quebra de linha \r\n (arquivo salvo no Windows).
  const m = prompt.slice(inicio).replace(/\r\n/g, "\n").match(/```\n([\s\S]*?)\n?```/);
  return m ? m[1].trim() : null;
}

// Bloco da apresentação (etapas 4 a 7, §10.34), quando a resposta leva o PDF:
// o PDF sai depois da autoridade ("Ela é uma profissional renomada…") e antes
// do convite; a promoção (quando `promocao` vem preenchida: vigente e ainda não
// enviada na conversa) entra logo antes do convite, se a IA não a mandou.
// Frase da etapa 5, a mesma do prompt. Se a resposta leva o PDF (1ª vez na
// conversa) e a IA esqueceu a frase, ela entra no fim do balão antes do PDF.
export const FRASE_AUTORIDADE_DRA =
  "Ela é uma profissional renomada, que possui metodologia e protocolos em Voz Profissional e Comunicação protegidos por direitos autorais, tamanha a satisfação de seus clientes.";
const PADRAO_AUTORIDADE = /profissional renomada/i;

export function ajustarBlocoApresentacao(
  saida: SaidaLead,
  opcoes: { promocao: string | null; autoridadeJaEnviada?: boolean }
): SaidaLead {
  if (saida.posicaoMidiaKit === null) return saida;
  const mensagens = [...saida.mensagens];
  let posicao = saida.posicaoMidiaKit;
  let convite = mensagens.map((m) => m.botoes.length > 0).lastIndexOf(true);
  const limite = convite >= 0 ? convite : mensagens.length;
  const autoridade = mensagens.findIndex((m) => PADRAO_AUTORIDADE.test(m.texto));
  if (autoridade >= posicao && autoridade < limite) posicao = autoridade + 1;
  if (convite >= 0 && posicao > convite) posicao = convite;
  let incluiuAutoridade = false;
  if (autoridade < 0 && !opcoes.autoridadeJaEnviada) {
    const antes = posicao - 1;
    if (antes >= 0 && mensagens[antes].botoes.length === 0) {
      mensagens[antes] = { ...mensagens[antes], texto: `${mensagens[antes].texto.trim()} ${FRASE_AUTORIDADE_DRA}` };
    } else {
      mensagens.splice(posicao, 0, { texto: FRASE_AUTORIDADE_DRA, botoes: [] });
      posicao++;
      if (convite >= 0) convite++;
    }
    incluiuAutoridade = true;
  }
  if (opcoes.promocao && !mensagens.some((m) => contemPromocaoNatal(m.texto))) {
    const onde = convite >= 0 ? convite : mensagens.length;
    mensagens.splice(Math.max(onde, posicao), 0, { texto: opcoes.promocao, botoes: [] });
    if (convite >= 0) convite++;
  }
  if (!incluiuAutoridade && posicao === saida.posicaoMidiaKit && mensagens.length === saida.mensagens.length) return saida;
  return { ...saida, mensagens, posicaoMidiaKit: posicao };
}

// Os ajustes de §10.34 juntos, na ordem da produção (responderLead.ts):
// sem "Entendi", sem promoção vencida e o bloco da apresentação em ordem.
export function ajustesBaloesLead(
  saida: SaidaLead,
  opcoes: { agora: Date; textosEnviados: string[]; prompt: string }
): SaidaLead {
  const promocaoPendente =
    promocaoNatalVigente(opcoes.agora) && !opcoes.textosEnviados.some((t) => contemPromocaoNatal(t));
  return ajustarBlocoApresentacao(semPromocaoVencida(semAberturaEntendi(saida), opcoes.agora), {
    promocao: promocaoPendente ? textoFixoDoPrompt(opcoes.prompt, "Promoção vigente") : null,
    autoridadeJaEnviada: opcoes.textosEnviados.some((t) => PADRAO_AUTORIDADE.test(t)),
  });
}

export function semPromocaoVencida(saida: SaidaLead, agora: Date): SaidaLead {
  if (promocaoNatalVigente(agora) || !saida.mensagens.some((m) => PADRAO_PROMOCAO_NATAL.test(m.texto))) return saida;
  let posicaoMidiaKit = saida.posicaoMidiaKit;
  const mensagens: MensagemLead[] = [];
  saida.mensagens.forEach((m, i) => {
    if (!PADRAO_PROMOCAO_NATAL.test(m.texto)) mensagens.push(m);
    else if (posicaoMidiaKit !== null && i < saida.posicaoMidiaKit!) posicaoMidiaKit--;
  });
  return { ...saida, mensagens, posicaoMidiaKit };
}

// Flags: WHATSAPP_IA_LEAD_ATIVA precisa ser "true" (ausente = desligada) e o
// kill switch geral WHATSAPP_IA_ATIVA não pode ser "false".
export function iaLeadHabilitada(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_IA_ATIVA !== "false" && env.WHATSAPP_IA_LEAD_ATIVA === "true";
}

export type MotivoNaoResponder = "ia_desligada" | "estado" | "rajada" | null;

// Decide, depois da espera da rajada, se a IA responde. Só responde se a IA
// estiver ligada, a conversa não estiver com humano/encerrada e a mensagem que
// disparou ainda for a última de entrada da conversa.
export function motivoParaNaoResponder(params: {
  iaHabilitada: boolean;
  estadoConversa: string;
  mensagemId: string;
  ultimaEntradaId: string | null;
}): MotivoNaoResponder {
  if (!params.iaHabilitada) return "ia_desligada";
  if (params.estadoConversa === ESTADO_AGUARDANDO_HUMANO || params.estadoConversa === ESTADO_ENCERRADA) {
    return "estado";
  }
  if (params.ultimaEntradaId !== params.mensagemId) return "rajada";
  return null;
}

// ---------------------------------------------------------------------------
// Travas do canal do consultório (CanalWhatsApp em Coexistência, §10.15).
// Valem só para conversa de canal LEAD (CanalWhatsApp), não para número de
// teste no canal da agenda.

export const JANELA_HUMANO_RECENTE_MS = 24 * 60 * 60 * 1000;

// WHATSAPP_LEAD_CANAL_SOMENTE_TESTE: só "false" libera a IA para qualquer
// remetente do canal. Ausente ou qualquer outro valor = só números de teste.
export function somenteTesteCanalLead(env: Record<string, string | undefined>): boolean {
  return env.WHATSAPP_LEAD_CANAL_SOMENTE_TESTE !== "false";
}

export type MotivoBloqueioCanalLead =
  | "paciente_cadastrado"
  | "lembrete_30min_recente"
  | "humano_recente"
  | "somente_teste"
  | null;

// Decide se a IA fica calada numa conversa do canal LEAD. A mensagem já foi
// gravada; aqui só se decide se a IA é chamada. Nenhum desses casos notifica.
// Número de teste (WHATSAPP_LEAD_TESTE_NUMEROS) ignora a regra de paciente
// cadastrado (o número de teste costuma ser paciente); as demais valem.
// Aviso de 30 min enviado pelo canal nas últimas 24h (§10.16) também cala a
// IA, inclusive para número de teste: quem responde ao aviso é paciente.
// Quem recebeu o modelo da planilha (§10.17) não cai em "somente teste": a
// trava de teste vale só para quem escreveu sem ter recebido o modelo.
export function motivoBloqueioCanalLead(params: {
  ehPacienteCadastrado: boolean;
  houveHumanoRecente: boolean;
  somenteTeste: boolean;
  ehNumeroTeste: boolean;
  houveLembrete30minRecente?: boolean;
  recebeuModeloPlanilha?: boolean;
  // Modo REAGENDAMENTO da confirmação do dia (§10.18): a pessoa é paciente e
  // respondeu NÃO. Só a trava de humano recente vale.
  modoReagendamento?: boolean;
}): MotivoBloqueioCanalLead {
  if (params.modoReagendamento) return params.houveHumanoRecente ? "humano_recente" : null;
  if (params.ehPacienteCadastrado && !params.ehNumeroTeste) return "paciente_cadastrado";
  if (params.houveLembrete30minRecente) return "lembrete_30min_recente";
  if (params.houveHumanoRecente) return "humano_recente";
  if (params.somenteTeste && !params.ehNumeroTeste && !params.recebeuModeloPlanilha) return "somente_teste";
  return null;
}

// Mensagem humana = saída que não foi da IA (eco do app do celular, envio
// pelo inbox, template enviado pelo inbox), dentro da janela. O modelo
// automático da planilha (§10.17) não conta: é ele que abre a conversa.
// Saídas automáticas gravadas com respondidaPorIa false que não são humano:
// o modelo da planilha (§10.17), as mensagens da confirmação do dia (§10.18)
// e o aviso de 30 min (§10.16; gravado na conversa AGENDA do canal, listado
// aqui para o modo paciente, §10.22, nunca tratá-lo como equipe).
export const TIPOS_SAIDA_AUTOMATICA = new Set<string>([
  TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD,
  ...TIPOS_MENSAGEM_CONFIRMACAO_DIA,
  TIPO_MENSAGEM_LEMBRETE_30MIN,
  TIPO_MENSAGEM_AVISO_SALA, // "Dra. na sala", comando da equipe (§10.23)
  TIPO_MENSAGEM_AVISO_ATRASO, // "a Dra. está com atraso", comando da equipe (§10.32)
  TIPO_MENSAGEM_SESSAO_COMECANDO, // 2 min antes da sessão online (§10.25)
  TIPO_MENSAGEM_AVISO_GRAVACAO, // gravação na pasta do Drive (§10.26)
]);

export function houveMensagemHumanaRecente(
  mensagens: { direcao: string; respondidaPorIa?: boolean; criadoEm: Date; tipo?: string }[],
  agora: Date,
  janelaMs = JANELA_HUMANO_RECENTE_MS
): boolean {
  const limite = agora.getTime() - janelaMs;
  return mensagens.some(
    (m) =>
      m.direcao === "saida" &&
      !m.respondidaPorIa &&
      !TIPOS_SAIDA_AUTOMATICA.has(m.tipo ?? "") &&
      m.criadoEm.getTime() >= limite
  );
}

// Eco do app WhatsApp Business (Coexistência): o humano assumiu. Conversa
// aberta para a IA passa a "aguardando_humano"; nos demais estados nada muda.
// Devolve o novo estado, ou null se não muda.
export function estadoAposEcoHumano(estadoAtual: string): string | null {
  return estadoAtual === "aberta" || estadoAtual === ESTADO_REAGENDAMENTO ? ESTADO_AGUARDANDO_HUMANO : null;
}

interface MensagemHistorico {
  direcao: string; // entrada | saida
  texto: string;
  tipo?: string;
  respondidaPorIa?: boolean;
}

// Uma "resposta da IA" = um bloco de mensagens de saída da IA seguidas (até 3
// textos + mídia kit). Conta blocos, não mensagens, sem coluna nova no banco.
export function contarRespostasIa(mensagens: MensagemHistorico[]): number {
  let total = 0;
  let anteriorEraIa = false;
  for (const m of mensagens) {
    const ehIa = m.direcao === "saida" && Boolean(m.respondidaPorIa);
    if (ehIa && !anteriorEraIa) total++;
    anteriorEraIa = ehIa;
  }
  return total;
}

export interface TurnoHistorico {
  role: "user" | "assistant";
  content: string;
}

// Histórico para o modelo: últimas N mensagens (já em ordem cronológica),
// entrada → user, saída → assistant, juntando mensagens seguidas do mesmo lado
// e começando sempre por user (exigência da API). Mensagem sem texto (áudio,
// imagem...) vira um marcador, para a IA saber que a pessoa mandou algo.
export function montarHistorico(
  mensagens: MensagemHistorico[],
  max = HISTORICO_MAX_MENSAGENS
): TurnoHistorico[] {
  const turnos: TurnoHistorico[] = [];
  // Edição antiga, mensagem apagada e reação não entram (TIPOS_ENTRADA_SEM_RESPOSTA).
  for (const m of mensagens.filter((m) => m.direcao !== "entrada" || entradaDisparaResposta(m)).slice(-max)) {
    const texto = m.texto.trim() || (m.direcao === "entrada" ? `[mensagem do tipo ${m.tipo ?? "desconhecido"}, sem texto]` : "");
    if (!texto) continue;
    const role = m.direcao === "entrada" ? "user" : "assistant";
    const ultimo = turnos[turnos.length - 1];
    if (ultimo && ultimo.role === role) ultimo.content += `\n${texto}`;
    else turnos.push({ role, content: texto });
  }
  if (turnos[0]?.role === "assistant") {
    turnos.unshift({ role: "user", content: "(conversa iniciada pela clínica)" });
  }
  return turnos;
}

// A última resposta da IA ficou pela metade? (§10.33) Verdade quando, antes
// das mensagens novas da pessoa, a última saída da conversa é da IA e não
// termina numa pergunta (texto com "?" no fim ou mensagem com botões) nem na
// frase de retorno: é o que sobra quando a resposta é interrompida por
// mensagem nova antes do convite. O PDF do mídia kit não conta.
export function respostaAnteriorInterrompida(mensagens: MensagemHistorico[]): boolean {
  let i = mensagens.length - 1;
  let novas = 0;
  while (i >= 0 && mensagens[i].direcao === "entrada") {
    if (entradaDisparaResposta(mensagens[i])) novas++;
    i--;
  }
  while (i >= 0 && mensagens[i].direcao === "saida" && mensagens[i].respondidaPorIa && mensagens[i].tipo === "documento") i--;
  const ultima = mensagens[i];
  if (novas === 0 || !ultima || ultima.direcao !== "saida" || !ultima.respondidaPorIa) return false;
  if (ultima.tipo === "botoes") return false;
  const texto = ultima.texto.replace(/[\s\p{Extended_Pictographic}\uFE0F]+$/u, "");
  return !texto.endsWith("?") && !ehFraseDeRetorno(texto);
}

export interface ContextoLead {
  agora: Date;
  nomeContato: string | null;
  palavraCta: string | null;
  // "planilha" = recebeu o modelo da planilha (§10.17); é o valor que o prompt
  // (lead-consultorio.md, etapa 1) espera.
  origem: "pessoa_escreveu" | "planilha";
  // Modelo da planilha que a conversa recebeu (modeloPrimeiroContatoRecebido).
  // "v2" = primeiro_contato_lead_v2, sem botões, que já pergunta a queixa
  // (§10.30). Ausente/null = modelo antigo, com botões.
  modeloPlanilha?: "v1" | "v2" | null;
  // A última resposta da IA foi interrompida antes do fim (respostaAnteriorInterrompida).
  respostaAnteriorInterrompida?: boolean;
  // Compra do curso Voz Exponencial pelo telefone (§10.36).
  alunoDoCurso?: AlunoDoCurso;
}

function linhaAlunoDoCurso(aluno: AlunoDoCurso): string {
  if (aluno.situacao !== "sim") return `- alunoDoCurso: ${aluno.situacao === "nao" ? "não" : "não sei"}`;
  const dados = [aluno.nome && `nome na compra: ${aluno.nome}`, aluno.pedido && `pedido: ${aluno.pedido}`].filter(Boolean);
  return `- alunoDoCurso: sim${dados.length ? ` (${dados.join("; ")})` : ""}`;
}

// Bloco de contexto anexado ao system prompt a cada chamada.
export function montarContexto(ctx: ContextoLead): string {
  const ehAluno = ctx.alunoDoCurso?.situacao === "sim";
  const fuso = "America/Sao_Paulo";
  const data = new Intl.DateTimeFormat("pt-BR", {
    timeZone: fuso,
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(ctx.agora);
  const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, hour: "2-digit", minute: "2-digit" }).format(
    ctx.agora
  );
  return [
    "## Contexto desta conversa (enviado pela plataforma)",
    `- Data de hoje (São Paulo): ${data}`,
    `- Horário atual (São Paulo): ${hora}`,
    `- Nome da pessoa: ${ctx.nomeContato ?? "desconhecido"}`,
    `- Palavra do CTA: ${ctx.palavraCta ?? "nenhuma"}`,
    `- Origem da conversa: ${ctx.origem === "planilha" ? "planilha (a pessoa recebeu o modelo enviado pela planilha)" : "pessoa_escreveu (a própria pessoa escreveu primeiro)"}`,
    ...(ctx.origem === "planilha"
      ? [
          `- Modelo da planilha: ${ctx.modeloPlanilha === "v2" ? "v2 (sem botões; já perguntou as queixas ou objetivos com a voz)" : "v1 (com os botões QUERO SABER MAIS e AGORA NÃO)"}`,
        ]
      : []),
    ...(ctx.alunoDoCurso ? [linhaAlunoDoCurso(ctx.alunoDoCurso)] : []),
    ...(ctx.respostaAnteriorInterrompida && ehAluno
      ? ["- Sua resposta anterior ficou pela metade: a pessoa escreveu de novo antes de você terminar. Considere todas as mensagens dela, sem repetir frase sua."]
      : []),
    ...(ctx.respostaAnteriorInterrompida && !ehAluno
      ? [
          "- Sua resposta anterior ficou pela metade: a pessoa escreveu de novo antes de você terminar. Considere todas as mensagens dela desde o começo da conversa, inclusive as que você já comentou: cite todas as queixas que ela contou (as antigas e a nova), sem repetir frase sua, e continue o roteiro de onde parou, até a próxima pergunta.",
        ]
      : []),
    "",
    "## Formato da resposta",
    "Responda só no formato estruturado pedido:",
    "- `assunto`: AVALIACAO, CURSO, MENTORIA, ALUNO ou REEMBOLSO, conforme o que a pessoa quer agora (na dúvida, AVALIACAO).",
    "- Só quando `assunto` é CURSO: no máximo 3 mensagens, contando a saudação e a pergunta final, e `botoes` sempre vazio.",
    "- `mensagens`: até 6, enviadas nesta ordem, cada uma num balão separado (uma ideia por mensagem). Cada uma tem `texto` e `botoes` (até 3 botões de no máximo 20 caracteres; lista vazia se não houver). A mensagem com botões é sempre a última.",
    ...(ehAluno ? [] : [`- Ação ENVIAR_MIDIA_KIT: marque \`enviarMidiaKitDepois: true\` na mensagem que deve vir logo antes do PDF. O PDF é enviado logo depois dela, com a legenda "${LEGENDA_MIDIA_KIT}" (não escreva essa frase), e antes da mensagem seguinte. Marque no máximo uma mensagem, e só se o material ainda não foi enviado nesta conversa.`]),
    "- `passarParaHumano`: { resumo } ou null (ação PASSAR_PARA_HUMANO).",
    "- `encerrar`: true para a ação ENCERRAR.",
    "- `acolhimentoTriste`: true quando a primeira mensagem acolhe luto, doença ou outra situação triste (então nenhum emoji alegre na resposta; 🙏 pode), senão false.",
  ].join("\n");
}
