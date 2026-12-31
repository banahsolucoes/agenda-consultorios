import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { ajustarLinkCurso, montarInstrucoesLead, perguntouValorAvaliacao, promptCursoVigente, protegerAssunto } from "./cursoMentoriaRegras";
import { SAIDA_LEAD_SCHEMA, ajustesBaloesLead, textoFixoDoPrompt, type SaidaLead } from "./leadRegras";
import { carregarPromptCurso, carregarPromptLead } from "./responderLead";

const promptLead = carregarPromptLead()!;
const promptCurso = carregarPromptCurso()!;
const ALUNO = { situacao: "sim" as const, nome: "Ana", pedido: "10" };
const NAO = { situacao: "nao" as const };
const ANTES = new Date("2027-01-01T02:59:59Z"); // 31/12 23:59:59 em SP
const DEPOIS = new Date("2027-01-01T03:00:00Z"); // 01/01 00:00 em SP

describe("instruções", () => {
  it("e) valor do curso só até 31/12/2026 23:59 de São Paulo; as marcas nunca aparecem", () => {
    const antes = promptCursoVigente(promptCurso, ANTES);
    const depois = promptCursoVigente(promptCurso, DEPOIS);
    expect(antes).toContain("R$ 197 à vista");
    expect(depois).not.toMatch(/197|397|18,78/);
    expect(depois).toContain("- Valor: você não sabe o preço atual.");
    expect(antes).not.toContain("você não sabe o preço atual");
    for (const t of [antes, depois, promptCursoVigente(promptCurso.replace(/\r?\n/g, "\r\n"), DEPOIS)]) {
      expect(t).not.toContain("ATE_31_12");
      expect(t).toContain("- Não inclui consulta individual com a Dra. Pâmela.\n- ");
    }
    expect(promptCursoVigente(promptCurso.replace(/\r?\n/g, "\r\n"), DEPOIS)).toBe(depois);
  });

  it("aluno: curso + Quem você é, Acolhimento e Estilo; sem roteiro nem valores da avaliação", () => {
    const t = montarInstrucoesLead({ promptLead, promptCurso, aluno: ALUNO, agora: ANTES });
    for (const s of ["## Quem você é", "## Acolhimento", "## Estilo", "## Quem já é aluno do curso"]) expect(t).toContain(s);
    for (const s of ["## O roteiro", "## Textos fixos", "## Ordem obrigatória", "## Ações", "R$ 800"]) expect(t).not.toContain(s);
  });

  it("não / não sei: lead inteiro + curso, com o assunto identificado no topo", () => {
    for (const aluno of [NAO, { situacao: "nao_sei" as const }]) {
      const t = montarInstrucoesLead({ promptLead, promptCurso, aluno, agora: ANTES });
      expect(t.startsWith(promptLead.trim())).toBe(true);
      expect(t).toContain("## Quem quer saber da mentoria");
    }
    expect(promptLead.indexOf("## Antes de tudo: identifique o assunto")).toBeLessThan(promptLead.indexOf("## Quem você é"));
  });

  it("o schema exige o assunto", () => expect(SAIDA_LEAD_SCHEMA.required).toContain("assunto"));
});

describe("protegerAssunto", () => {
  const saida = (assunto: SaidaLead["assunto"], textos: (string | [string, string[]])[], extra: Partial<SaidaLead> = {}): SaidaLead => ({
    assunto,
    mensagens: textos.map((t) => (typeof t === "string" ? { texto: t, botoes: [] } : { texto: t[0], botoes: t[1] })),
    posicaoMidiaKit: null,
    passarParaHumano: null,
    encerrar: false,
    ...extra,
  });
  const proteger = (s: SaidaLead, perguntou = false, aluno: typeof ALUNO | typeof NAO = NAO) =>
    protegerAssunto(s, { promptLead, promptCurso, aluno, perguntouValorAvaliacao: perguntou, agora: ANTES });
  const textos = (s: SaidaLead) => s.mensagens.map((m) => m.texto);
  const CONVITE: [string, string[]] = [
    "O próximo passo é a avaliação com a Dra. Pâmela, pra chegarmos exatamente no que a sua voz precisa. Vamos agendar sua avaliação?",
    ["SIM", "TIRAR DÚVIDAS"],
  ];

  it("h) avaliação: a resposta não muda em nada", () => {
    const s = saida("AVALIACAO", ["Oi", textoFixoDoPrompt(promptLead, "Valor sem promoção")!, CONVITE], { posicaoMidiaKit: 1 });
    expect(proteger(s).saida).toBe(s);
  });

  it("curso: sem PDF, convite e textos fixos, e ajustesBaloesLead não os coloca de volta (nem com o Natal valendo)", () => {
    const fixos = ["Como funciona a avaliação", "Promoção vigente", "Valor sem promoção", "Pagamento, sessões e gravações"].map(
      (t) => textoFixoDoPrompt(promptLead, t)!
    );
    const s = proteger(saida("CURSO", ["O curso é online e gravado.", ...fixos, CONVITE], { posicaoMidiaKit: 1 })).saida;
    const final = ajustesBaloesLead(s, { agora: new Date("2026-12-20T12:00:00Z"), textosEnviados: [], prompt: promptLead });
    expect(textos(final)).toEqual(["O curso é online e gravado."]);
    expect(final.posicaoMidiaKit).toBeNull();
    expect(final.passarParaHumano).toBeNull();
  });

  it("tira só a frase do convite quando ela vem junto de outra; mantém valor e link do curso", () => {
    const curso = "O curso está de R$ 397 por R$ 197 à vista, ou 12x de R$ 18,78.\nhttps://pamelarachid.com.br/voz-exponencial/";
    const s = proteger(saida("CURSO", [curso, "Ficou alguma dúvida? Vamos agendar sua avaliação?"])).saida;
    expect(textos(s)).toEqual([curso, "Ficou alguma dúvida?"]);
  });

  it("valor da avaliação só passa se a pessoa perguntou; promoção de Natal nunca", () => {
    const t = "A avaliação é separada do curso. O valor é R$ 800,00.";
    expect(textos(proteger(saida("ALUNO", [t])).saida)).toEqual(["A avaliação é separada do curso."]);
    expect(textos(proteger(saida("ALUNO", [t]), true).saida)).toEqual([t]);
    const natal = proteger(saida("CURSO", ["Oi!", textoFixoDoPrompt(promptLead, "Promoção vigente")!]), true).saida;
    expect(textos(natal)).toEqual(["Oi!"]);
  });

  it("aluno com assunto AVALIACAO também é protegido", () => {
    const r = proteger(saida("AVALIACAO", ["Por nada!", CONVITE], { posicaoMidiaKit: 1 }), false, ALUNO).saida;
    expect(r).toMatchObject({ assunto: "ALUNO", posicaoMidiaKit: null });
    expect(textos(r)).toEqual(["Por nada!"]);
  });

  it("ficou vazia: frase de retorno e passagem", () => {
    const r = proteger(saida("CURSO", [CONVITE], { encerrar: true })).saida;
    expect(textos(r)).toEqual(["Vamos verificar aqui e já te retornamos 😊"]);
    expect(r.passarParaHumano).not.toBeNull();
    expect(r.encerrar).toBe(false);
  });

  it("d) reembolso: força a passagem e o começo do resumo", () => {
    const r = proteger(saida("REEMBOLSO", ["Seu pedido está anotado."], { encerrar: true }), false, ALUNO);
    expect(r.reembolsoForcado).toBe(true);
    expect(r.saida.encerrar).toBe(false);
    expect(r.saida.passarParaHumano!.resumo).toMatch(/^REEMBOLSO CURSO: nome: Ana; pedido: 10/);
    const jaPassa = proteger(saida("REEMBOLSO", ["Ok."], { passarParaHumano: { resumo: "REEMBOLSO CURSO Ana, 10" } }));
    expect(jaPassa.saida.passarParaHumano!.resumo).toBe("REEMBOLSO CURSO Ana, 10");
    expect(textos(proteger(saida("REEMBOLSO", [])).saida)).toEqual(["Vamos verificar aqui e já te retornamos 🙏"]);
  });
});

describe("CURSO: sem botões e com o link da página", () => {
  const LINK = "https://pamelarachid.com.br/voz-exponencial/";
  const FRASE = `Aqui está a página com todos os detalhes: ${LINK}`;
  const PRECO = "O curso está de R$ 397 por R$ 197 à vista, até 31/12/2026.";
  const PERGUNTA = "Você já canta? O que gostaria de melhorar na sua voz?";
  const s = (textos: string[], extra: Partial<SaidaLead> = {}): SaidaLead => ({
    assunto: "CURSO", mensagens: textos.map((texto) => ({ texto, botoes: [] })), posicaoMidiaKit: null, passarParaHumano: null, encerrar: false, ...extra,
  });
  const ajustar = (
    saida: SaidaLead, fala: string,
    { enviados = [], aluno = NAO }: { enviados?: string[]; aluno?: typeof ALUNO | typeof NAO } = {}
  ) => {
    const r = ajustarLinkCurso(saida, { promptCurso, aluno, textosEnviados: enviados, turnos: [{ role: "user", content: fala }] });
    return { ...r, textos: r.saida.mensagens.map((m) => m.texto) };
  };

  it("retira os botões e mantém o texto; nos outros assuntos ficam", () => {
    const com = (assunto: SaidaLead["assunto"]) =>
      protegerAssunto(
        s([], { assunto, mensagens: [{ texto: "Quer conhecer melhor o curso?", botoes: ["SIM", "NÃO"] }] }),
        { promptLead, promptCurso, aluno: NAO, perguntouValorAvaliacao: false, agora: ANTES }
      ).saida.mensagens;
    expect(com("CURSO")).toEqual([{ texto: "Quer conhecer melhor o curso?", botoes: [] }]);
    expect(com("MENTORIA")[0].botoes).toEqual(["SIM", "NÃO"]);
    expect(com("AVALIACAO")[0].botoes).toEqual(["SIM", "NÃO"]);
  });

  it("preço fora da lista vigente não sai: inventado, ou o antigo depois de 31/12", () => {
    const rodar = (textos: string[], agora: Date, perguntou = false) =>
      protegerAssunto(s(textos), { promptLead, promptCurso, aluno: NAO, perguntouValorAvaliacao: perguntou, agora }).saida.mensagens.map((m) => m.texto);
    const NA_PAGINA = "O valor atual do curso está na página.";
    expect(rodar(["O curso é de *R$ 497,00* e parcela no cartão. Você já canta?"], DEPOIS)).toEqual([`${NA_PAGINA} Você já canta?`]);
    expect(rodar([PRECO, "São 12x de R$ 18,78."], DEPOIS)).toEqual([NA_PAGINA]);
    expect(rodar([PRECO, "São 12x de R$ 18,78."], ANTES)).toEqual([PRECO, "São 12x de R$ 18,78."]);
    expect(rodar([`${PRECO} Você economiza R$ 200.`], ANTES)).toEqual([PRECO]);
    // Valor da avaliação que a pessoa pediu continua saindo.
    expect(rodar(["A avaliação é R$ 800,00."], DEPOIS, true)).toEqual(["A avaliação é R$ 800,00."]);
  });

  it("mais de 3 mensagens: as do meio viram uma, sem perder texto; outros assuntos não mudam", () => {
    const cinco = ["Oi!", "a1", "b2", "c3", PERGUNTA];
    const rodar = (assunto: SaidaLead["assunto"]) =>
      protegerAssunto(s(cinco, { assunto }), { promptLead, promptCurso, aluno: NAO, perguntouValorAvaliacao: false, agora: ANTES }).saida.mensagens.map((m) => m.texto);
    expect(rodar("CURSO")).toEqual(["Oi!", "a1\n\nb2\n\nc3", PERGUNTA]);
    expect(rodar("MENTORIA")).toEqual(cinco);
  });

  it("caso real: preço sem link → link na mensagem do preço", () => {
    const r = ajustar(s(["Oi!", PRECO, PERGUNTA]), "Quanto custa o curso voz exponencial");
    expect(r.link).toBe("acrescentado");
    expect(r.textos).toEqual(["Oi!", `${PRECO}\n\n${FRASE}`, PERGUNTA]);
    // Preço na resposta basta, mesmo sem a pessoa perguntar.
    expect(ajustar(s([PRECO]), "sim").textos).toEqual([`${PRECO}\n\n${FRASE}`]);
  });

  it("sem preço na resposta: última mensagem antes da pergunta", () => {
    for (const fala of ["como funciona o curso?", "quanto custa?", "quero comprar", "me manda o link"]) {
      expect(ajustar(s(["Oi!", "São aulas gravadas.", PERGUNTA]), fala).textos, fala).toEqual(["Oi!", `São aulas gravadas.\n\n${FRASE}`, PERGUNTA]);
    }
    expect(ajustar(s(["São aulas gravadas."]), "como funciona?").textos).toEqual([`São aulas gravadas.\n\n${FRASE}`]);
  });

  it("pergunta na mesma mensagem: o link entra antes dela", () => {
    expect(ajustar(s(["São aulas gravadas. Você já canta? 😊"]), "como funciona?").textos).toEqual([
      `São aulas gravadas.\n\n${FRASE}\n\nVocê já canta? 😊`,
    ]);
    expect(ajustar(s(["Você já canta?"]), "como funciona?").textos).toEqual([`${FRASE}\n\nVocê já canta?`]);
  });

  it("não acrescenta: link na resposta ou já enviado, sem pergunta, aluno, passagem, encerramento, saúde, outro assunto", () => {
    const base = s([PRECO]);
    const fala = "quanto custa o curso?";
    const casos = [
      ajustar(s([`${PRECO} pamelarachid.com.br/voz-exponencial`]), fala),
      ajustar(base, fala, { enviados: [FRASE] }),
      ajustar(s(["Que bom que você canta."]), "eu canto na igreja"),
      ajustar(base, fala, { aluno: ALUNO }),
      ajustar(s([PRECO], { passarParaHumano: { resumo: "desconto" } }), fala),
      ajustar(s([PRECO], { encerrar: true }), fala),
      ajustar(base, "quanto custa? tive traqueostomia"),
      ajustar(s([PRECO], { assunto: "MENTORIA" }), fala),
      ajustar(s([PRECO], { assunto: "AVALIACAO" }), fala),
      ajustar(s([PRECO], { assunto: "REEMBOLSO" }), fala),
    ];
    for (const [i, c] of casos.entries()) expect(c.link, `caso ${i}`).toBeNull();
  });

  it("passagem por saúde: o link que a IA mandou sai, junto da frase que o apresentava", () => {
    const passa = { passarParaHumano: { resumo: "CURSO + SAÚDE" } };
    const r = ajustar(s(["Imagino como foi duro.", `Conheça por aqui:\n${LINK}`, "Vamos verificar aqui e já te retornamos 🙏"], passa), "quero o curso, mas tive traqueostomia");
    expect(r.link).toBe("retirado");
    expect(r.textos).toEqual(["Imagino como foi duro.", "Vamos verificar aqui e já te retornamos 🙏"]);
    expect(ajustar(s([FRASE], passa), "perdi a voz").textos).toEqual(["Vamos verificar aqui e já te retornamos 🙏"]);
    // Passagem por outro motivo: o link da IA fica.
    expect(ajustar(s([FRASE], { passarParaHumano: { resumo: "desconto" } }), "tem desconto?").textos).toEqual([FRASE]);
  });
});

describe("perguntouValorAvaliacao", () => {
  const t = (fala: string, anterior = "Oi!") => [
    { role: "assistant" as const, content: anterior },
    { role: "user" as const, content: fala },
  ];
  it("só quando o preço é da avaliação", () => {
    expect(perguntouValorAvaliacao(t("e quanto custa a avaliação?"))).toBe(true);
    expect(perguntouValorAvaliacao(t("quanto é?", "A avaliação é um atendimento individual, à parte."))).toBe(true);
    expect(perguntouValorAvaliacao(t("quanto custa o curso?", "Quer o curso ou o atendimento individual?"))).toBe(false);
    expect(perguntouValorAvaliacao(t("quanto custa?"))).toBe(false);
    expect(perguntouValorAvaliacao(t("obrigado"))).toBe(false);
  });
});
