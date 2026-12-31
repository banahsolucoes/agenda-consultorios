import type { AlunoDoCurso } from "@/lib/whatsapp/alunosCurso";
import {
  MENSAGEM_PASSAGEM_HUMANO,
  MENSAGEM_PASSAGEM_HUMANO_SOBRIA,
  chaveFrase,
  frasesDaLinha,
  type MensagemLead,
  type SaidaLead,
  type TurnoHistorico,
} from "@/lib/ia/leadRegras";

// Curso Voz Exponencial e Mentoria FonoElite na IA do lead (ARCHITECTURE.md
// §10.36): montagem das instruções e proteção da resposta. Puro.

// ---------------------------------------------------------------------------
// Instruções

export const FIM_VALOR_CURSO_SP = "2026-12-31"; // último dia, em São Paulo

// Tira as marcas [ATE_31_12]; depois de 31/12/2026 tira também o que há entre elas.
export function promptCursoVigente(promptCurso: string, agora: Date): string {
  const diaSP = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora);
  const vigente = diaSP <= FIM_VALOR_CURSO_SP;
  return promptCurso
    .replace(/\r\n/g, "\n")
    .replace(/^\[ATE_31_12\]\n([\s\S]*?)^\[\/ATE_31_12\]\n?/gm, (_tudo, dentro: string) => (vigente ? dentro : ""));
}

// Seção "## <título>..." inteira, até a próxima "## ".
export function secaoDoPrompt(prompt: string, titulo: string): string | null {
  const texto = prompt.replace(/\r\n/g, "\n");
  const inicio = `\n${texto}`.indexOf(`\n## ${titulo}`);
  if (inicio < 0) return null;
  const fim = texto.indexOf("\n## ", inicio + 1);
  return texto.slice(inicio, fim < 0 ? undefined : fim).trim();
}

export const SECOES_LEAD_PARA_ALUNO = ["Quem você é", "Acolhimento", "Estilo"];

const ABERTURA_ALUNO = `# Instruções da IA — aluno do curso Voz Exponencial

Você é a Daiane, assistente da Dra. Pâmela Rachid (fonoaudióloga), atendendo pelo WhatsApp dela, em português do Brasil. A pessoa desta conversa já comprou o curso Voz Exponencial.

As seções "Quem você é", "Acolhimento" e "Estilo" valem para o tom. Se elas citarem o roteiro, etapas, a apresentação da Dra. ou o mídia kit, ignore: nada disso existe nesta conversa. Questão de saúde segue "Curso e saúde" (passe para humano), mesmo que "Acolhimento" diga para seguir o roteiro.
Ao passar para humano, avise com "Vamos verificar aqui e já te retornamos 😊" (🙏 no lugar do 😊 em situação triste ou reembolso). Nunca prometa retorno sem passar para humano.
O valor e os horários da avaliação individual não estão nestas instruções: se a pessoa pedir o valor ou quiser agendar, passe para humano. Nunca invente valor.`;

// Aluno: só as instruções do curso + tom. Demais: roteiro inteiro + curso.
export function montarInstrucoesLead(p: {
  promptLead: string;
  promptCurso: string;
  aluno: AlunoDoCurso;
  agora: Date;
}): string {
  const curso = promptCursoVigente(p.promptCurso, p.agora).trim();
  if (p.aluno.situacao !== "sim") return `${p.promptLead.trim()}\n\n${curso}`;
  const secoes = SECOES_LEAD_PARA_ALUNO.map((t) => secaoDoPrompt(p.promptLead, t)).filter((s) => s !== null);
  return [ABERTURA_ALUNO, ...secoes, curso].join("\n\n");
}

// ---------------------------------------------------------------------------
// Proteção da resposta

const PADRAO_PRECO = /\b(quanto|preco|precos|valor|valores|custa|custo|investimento|caro)\b/;
const PADRAO_AVALIACAO = /\b(avaliacao|consulta|consultas|atendimento|atendimentos|sessao|sessoes|individual)\b/;
const PADRAO_OUTRO_PRODUTO = /\b(curso|aulas|mentoria)\b/;

// A pessoa perguntou, na última fala, o valor da avaliação/atendimento? Um
// "quanto custa?" sem dizer do quê vale se a fala anterior nossa era sobre isso.
export function perguntouValorAvaliacao(turnos: TurnoHistorico[]): boolean {
  const ultima = turnos[turnos.length - 1];
  if (ultima?.role !== "user") return false;
  const fala = chaveFrase(ultima.content);
  if (!PADRAO_PRECO.test(fala)) return false;
  if (PADRAO_AVALIACAO.test(fala)) return true;
  const anterior = chaveFrase(turnos[turnos.length - 2]?.content ?? "");
  return !PADRAO_OUTRO_PRODUTO.test(fala) && PADRAO_AVALIACAO.test(anterior);
}

// Valores em reais de um texto, em centavos ("R$ 800,00", "800 reais").
function valoresEmReais(texto: string): number[] {
  return [...texto.matchAll(/R\$\s*(\d[\d.]*)(?:,(\d{2}))?|\b(\d[\d.]*)(?:,(\d{2}))?\s*reais\b/gi)].map(
    (m) => Number((m[1] ?? m[3]).replace(/\./g, "")) * 100 + Number(m[2] ?? m[4] ?? 0)
  );
}

function linhasDosBlocos(texto: string): string[] {
  return [...texto.replace(/\r\n/g, "\n").matchAll(/```\n([\s\S]*?)\n?```/g)]
    .flatMap((m) => m[1].split("\n"))
    .map(chaveFrase)
    .filter((c) => c.length >= 3);
}

const PADRAO_CONVITE = /\bagendar (a |uma |sua |a sua )?avaliacao\b|\bproximo passo e a avaliacao\b/;
const PADRAO_MATERIAL = /\bmaterial de apresentacao\b/;
const BOTAO_CONVITE = "tirar duvidas";
const PREFIXO_REEMBOLSO = "REEMBOLSO CURSO";

// Assunto que não é a avaliação: tira o PDF, o convite (SIM / TIRAR DÚVIDAS), os
// textos fixos da avaliação e, se a pessoa não perguntou, o valor dela. Roda
// antes de ajustesBaloesLead, que só mexe em resposta com PDF e por isso não
// repõe nada. REEMBOLSO sempre passa para humano.
export function protegerAssunto(
  saida: SaidaLead,
  ctx: { promptLead: string; promptCurso: string; aluno: AlunoDoCurso; perguntouValorAvaliacao: boolean }
): { saida: SaidaLead; retiradas: number; reembolsoForcado: boolean } {
  let assunto = saida.assunto ?? "AVALIACAO";
  // Para aluno o roteiro da avaliação nunca vale.
  if (assunto === "AVALIACAO" && ctx.aluno.situacao === "sim") assunto = "ALUNO";
  if (assunto === "AVALIACAO") return { saida, retiradas: 0, reembolsoForcado: false };

  const secaoFixos = secaoDoPrompt(ctx.promptLead, "Textos fixos") ?? "";
  const linhasFixas = new Set(linhasDosBlocos(secaoFixos));
  // Linhas de promoção não passam nem com pergunta de valor (podem estar vencidas).
  const inicioPromocao = secaoFixos.indexOf("### Promoção vigente");
  const linhasPromocao = new Set(linhasDosBlocos(inicioPromocao < 0 ? "" : secaoFixos.slice(inicioPromocao).split("\n### ")[0]));
  const valoresCurso = new Set(valoresEmReais(ctx.promptCurso));
  const valoresAvaliacao = new Set(valoresEmReais(ctx.promptLead).filter((v) => !valoresCurso.has(v)));
  const temValorAvaliacao = (t: string) => valoresEmReais(t).some((v) => valoresAvaliacao.has(v));

  let retiradas = saida.posicaoMidiaKit === null ? 0 : 1;
  const mensagens: MensagemLead[] = [];
  for (const m of saida.mensagens) {
    const linhas = m.texto.split("\n").map((linha) => {
      const chaveLinha = chaveFrase(linha);
      const valorPedido = ctx.perguntouValorAvaliacao && temValorAvaliacao(linha);
      if (linhasPromocao.has(chaveLinha) || (linhasFixas.has(chaveLinha) && !valorPedido)) {
        retiradas++;
        return null;
      }
      const frases = frasesDaLinha(linha);
      const ficam = frases.filter((f) => {
        const c = chaveFrase(f);
        return !PADRAO_CONVITE.test(c) && !PADRAO_MATERIAL.test(c) && (ctx.perguntouValorAvaliacao || !temValorAvaliacao(f));
      });
      if (ficam.length === frases.length) return linha;
      retiradas += frases.length - ficam.length;
      return ficam.join(" ").trim() || null;
    });
    const texto = linhas
      .filter((l) => l !== null)
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    const ehConvite = m.botoes.some((b) => chaveFrase(b) === BOTAO_CONVITE);
    if (ehConvite) retiradas++;
    // Sobrou só emoji ou pontuação: não é mensagem.
    if (/[\p{L}\p{N}]/u.test(texto)) mensagens.push({ texto, botoes: ehConvite ? [] : m.botoes });
  }

  let { passarParaHumano, encerrar } = saida;
  const reembolso = assunto === "REEMBOLSO";
  const reembolsoForcado = reembolso && !passarParaHumano;
  if (reembolso) {
    const aluno = ctx.aluno.situacao === "sim" ? ctx.aluno : null;
    const resumo =
      passarParaHumano?.resumo ||
      [aluno?.nome && `nome: ${aluno.nome}`, aluno?.pedido && `pedido: ${aluno.pedido}`, "a pessoa pediu reembolso ou cancelamento"]
        .filter(Boolean)
        .join("; ");
    passarParaHumano = { resumo: resumo.startsWith(PREFIXO_REEMBOLSO) ? resumo : `${PREFIXO_REEMBOLSO}: ${resumo}` };
    encerrar = false;
  }
  if (mensagens.length === 0 && (retiradas > 0 || reembolso)) {
    mensagens.push({
      texto: reembolso || saida.acolhimentoTriste ? MENSAGEM_PASSAGEM_HUMANO_SOBRIA : MENSAGEM_PASSAGEM_HUMANO,
      botoes: [],
    });
    passarParaHumano ??= { resumo: `A resposta da IA (assunto ${assunto}) só tinha textos da avaliação e foi retirada. Responder a pessoa.` };
    encerrar = false;
  }
  return {
    saida: { ...saida, assunto, mensagens, posicaoMidiaKit: null, passarParaHumano, encerrar },
    retiradas,
    reembolsoForcado,
  };
}
