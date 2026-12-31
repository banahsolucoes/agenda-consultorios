import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { montarInstrucoesLead, perguntouValorAvaliacao, promptCursoVigente, protegerAssunto } from "./cursoMentoriaRegras";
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
    protegerAssunto(s, { promptLead, promptCurso, aluno, perguntouValorAvaliacao: perguntou });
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
