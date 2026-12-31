import type { AlunoDoCurso } from "@/lib/whatsapp/alunosCurso";
import {
  MAX_CARACTERES_TEXTO,
  MENSAGEM_PASSAGEM_HUMANO,
  MENSAGEM_PASSAGEM_HUMANO_SOBRIA,
  chaveFrase,
  frasesDaLinha,
  truncar,
  type MensagemLead,
  type SaidaLead,
  type TurnoHistorico,
} from "@/lib/ia/leadRegras";

// Curso Voz Exponencial e Mentoria FonoElite na IA do lead (ARCHITECTURE.md
// §10.36): montagem das instruções e proteção da resposta. Puro.

// ---------------------------------------------------------------------------
// Instruções

export const FIM_VALOR_CURSO_SP = "2026-12-31"; // último dia, em São Paulo

// Sem isto, a IA de verdade inventou preço ("R$ 497,00") com a data de janeiro.
const SEM_VALOR_VIGENTE =
  "- Valor: você não sabe o preço atual. Nunca escreva um número: diga só que o valor atual está na página, com o link.\n";

// Tira as marcas [ATE_31_12]; depois de 31/12/2026 tira também o que há entre
// elas e avisa que não há preço.
export function promptCursoVigente(promptCurso: string, agora: Date): string {
  const diaSP = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(agora);
  const vigente = diaSP <= FIM_VALOR_CURSO_SP;
  return promptCurso
    .replace(/\r\n/g, "\n")
    .replace(/^\[ATE_31_12\]\n([\s\S]*?)^\[\/ATE_31_12\]\n?/gm, (_tudo, dentro: string) => (vigente ? dentro : SEM_VALOR_VIGENTE));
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
export const MAX_MENSAGENS_CURSO = 3;
const VALOR_NA_PAGINA = "O valor atual do curso está na página.";
const PREFIXO_REEMBOLSO = "REEMBOLSO CURSO";

// Assunto que não é a avaliação: tira o PDF, o convite (SIM / TIRAR DÚVIDAS), os
// textos fixos da avaliação e, se a pessoa não perguntou, o valor dela. Roda
// antes de ajustesBaloesLead, que só mexe em resposta com PDF e por isso não
// repõe nada. REEMBOLSO sempre passa para humano.
export function protegerAssunto(
  saida: SaidaLead,
  ctx: { promptLead: string; promptCurso: string; aluno: AlunoDoCurso; perguntouValorAvaliacao: boolean; agora: Date }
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

  // CURSO: só sai preço que está na lista vigente. Preço inventado, ou o antigo
  // depois de 31/12, vira "o valor atual está na página".
  const valoresVigentes = new Set(valoresEmReais(promptCursoVigente(ctx.promptCurso, ctx.agora)));
  const precoInvalido = (t: string) =>
    assunto === "CURSO" &&
    valoresEmReais(t).some((v) => !valoresVigentes.has(v) && !(ctx.perguntouValorAvaliacao && valoresAvaliacao.has(v)));
  let avisarValorNaPagina = !saida.mensagens
    .flatMap((m) => m.texto.split("\n").flatMap(frasesDaLinha))
    .some((f) => !precoInvalido(f) && valoresEmReais(f).some((v) => valoresVigentes.has(v)));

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
      const ficam = frases.flatMap((f) => {
        if (precoInvalido(f)) {
          if (!avisarValorNaPagina || temValorAvaliacao(f)) return [];
          avisarValorNaPagina = false;
          return [VALOR_NA_PAGINA];
        }
        const c = chaveFrase(f);
        const fica = !PADRAO_CONVITE.test(c) && !PADRAO_MATERIAL.test(c) && (ctx.perguntouValorAvaliacao || !temValorAvaliacao(f));
        return fica ? [f] : [];
      });
      const mudaram = frases.filter((f) => !ficam.includes(f)).length;
      if (mudaram === 0) return linha;
      retiradas += mudaram;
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
    // No assunto CURSO nenhum botão sai (a pessoa responde por escrito).
    const semBotoes = ehConvite || assunto === "CURSO";
    if (semBotoes && !ehConvite && m.botoes.length > 0) retiradas++;
    if (/[\p{L}\p{N}]/u.test(texto)) mensagens.push({ texto, botoes: semBotoes ? [] : m.botoes });
  }

  // CURSO: no máximo 3 mensagens. A primeira e a última ficam; as do meio viram uma.
  if (assunto === "CURSO" && mensagens.length > MAX_MENSAGENS_CURSO) {
    const meio = mensagens.slice(1, -1).map((m) => m.texto).join("\n\n");
    mensagens.splice(1, mensagens.length - 2, { texto: truncar(meio, MAX_CARACTERES_TEXTO), botoes: [] });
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

// ---------------------------------------------------------------------------
// Link da página do curso

const PADRAO_INTERESSE_CURSO =
  /\b(comprar|compro|compra|adquirir|pagar|parcelas?|parcelad[oa]|parcelar|inscrever|inscricao|matricula|link|pagina|site)\b|\bcomo (e que )?funciona\b|\bcomo e o curso\b|\bquero o curso\b/;
// Mesma lista de "Curso e saúde" do prompt.
const PADRAO_SAUDE =
  /\b(cirurgias?|operei|operad[oa]|intubacao|intubad[oa]|entubad[oa]|traqueo\w*|avc|derrame|traumatismo|nodulos?|polipos?|dor|dores)\b|\bperd\w* (a |da |de |minha )*voz\b|\bsem voz\b/;

export function linkDoCurso(promptCurso: string): string | null {
  return promptCurso.match(/https?:\/\/[^\s"]+/)?.[0] ?? null;
}

// Sem "https://" nem barra final: é como se confere se o link já está num texto.
const nucleoDoLink = (link: string) => link.replace(/^https?:\/\/|\/+$/g, "").toLowerCase();

// Põe a frase do link no fim do texto, mas antes da pergunta que o encerra.
function comLink(texto: string, frase: string): string {
  if (!/\?[^\p{L}\p{N}]*$/u.test(texto)) return `${texto}\n\n${frase}`;
  const linhas = texto.split("\n");
  const frases = frasesDaLinha(linhas.pop()!);
  const pergunta = frases.pop()!;
  const antes = [...linhas, frases.join(" ")].join("\n").trim();
  return [antes, frase, pergunta].filter(Boolean).join("\n\n");
}

function semLink(mensagens: MensagemLead[], temLink: (t: string) => boolean): MensagemLead[] {
  return mensagens.flatMap((m) => {
    const linhas = m.texto.split("\n").map((l) => (temLink(l) ? frasesDaLinha(l).filter((f) => !temLink(f)).join(" ") : l));
    let texto = linhas.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    // "Conheça por aqui:" que apresentava o link, na linha ou no balão anterior.
    if (texto.endsWith(":")) {
      const resto = texto.split("\n");
      resto.push(frasesDaLinha(resto.pop()!).slice(0, -1).join(" "));
      texto = resto.join("\n").trim();
    }
    return /[\p{L}\p{N}]/u.test(texto) ? [{ ...m, texto }] : [];
  });
}

// Roda no fim, depois de garantirEntregaOuPassagem (§10.36):
// - CURSO sem passagem: se a resposta traz o preço do curso, ou a pessoa
//   perguntou preço, compra ou como funciona, e o link ainda não saiu na
//   conversa, ele entra na mensagem do preço ou na última antes da pergunta;
// - passagem para humano com questão de saúde: o link não sai.
// Reembolso e aluno não recebem link de compra pelo código.
export function ajustarLinkCurso(
  saida: SaidaLead,
  ctx: { promptCurso: string; aluno: AlunoDoCurso; turnos: TurnoHistorico[]; textosEnviados: string[] }
): { saida: SaidaLead; link: "acrescentado" | "retirado" | null } {
  const nada = { saida, link: null };
  const link = linkDoCurso(ctx.promptCurso);
  if (!link || saida.assunto === "REEMBOLSO") return nada;
  const temLink = (t: string) => t.toLowerCase().includes(nucleoDoLink(link));
  const falas = ctx.turnos.filter((t) => t.role === "user").map((t) => chaveFrase(t.content));
  const saude = [...falas, chaveFrase(saida.passarParaHumano?.resumo ?? "")].some((f) => PADRAO_SAUDE.test(f));
  const naResposta = saida.mensagens.some((m) => temLink(m.texto));

  if (saida.passarParaHumano) {
    if (!saude || !naResposta) return nada;
    const mensagens = semLink(saida.mensagens, temLink);
    if (mensagens.length === 0) mensagens.push({ texto: MENSAGEM_PASSAGEM_HUMANO_SOBRIA, botoes: [] });
    return { saida: { ...saida, mensagens }, link: "retirado" };
  }

  if (saida.assunto !== "CURSO" || saida.encerrar || saude || ctx.aluno.situacao === "sim") return nada;
  if (saida.mensagens.length === 0 || naResposta || ctx.textosEnviados.some(temLink)) return nada;
  const valoresCurso = new Set(valoresEmReais(ctx.promptCurso));
  const iPreco = saida.mensagens.findIndex((m) => valoresEmReais(m.texto).some((v) => valoresCurso.has(v)));
  if (iPreco < 0 && !falas.some((f) => PADRAO_PRECO.test(f) || PADRAO_INTERESSE_CURSO.test(f))) return nada;

  const ultima = saida.mensagens.length - 1;
  const terminaEmPergunta = /\?[^\p{L}\p{N}]*$/u.test(saida.mensagens[ultima].texto);
  const onde = iPreco >= 0 ? iPreco : terminaEmPergunta && ultima > 0 ? ultima - 1 : ultima;
  const frase = `Aqui está a página com todos os detalhes: ${link}`;
  const mensagens = saida.mensagens.map((m, i) => (i === onde ? { ...m, texto: comLink(m.texto, frase) } : m));
  return { saida: { ...saida, mensagens }, link: "acrescentado" };
}
