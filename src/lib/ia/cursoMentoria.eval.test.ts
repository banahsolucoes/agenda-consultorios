import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { carregarPromptCurso, carregarPromptLead } from "@/lib/ia/responderLead";
import { ajustarLinkCurso, montarInstrucoesLead, perguntouValorAvaliacao, protegerAssunto } from "@/lib/ia/cursoMentoriaRegras";
import {
  SAIDA_LEAD_SCHEMA,
  ajustesBaloesLead,
  garantirEntregaOuPassagem,
  montarContexto,
  montarHistorico,
  normalizarSaidaLead,
  planejarEnvios,
  removerRepeticoesLead,
  saidaLeadSemEmojisAlegres,
} from "@/lib/ia/leadRegras";
import type { AlunoDoCurso } from "@/lib/whatsapp/alunosCurso";

// Curso, mentoria e aluno (ARCHITECTURE.md §10.36), contra a IA de verdade, com
// as instruções e o pós-processamento da produção. Uma chamada por caso, para
// economizar crédito. Não roda no `npm test`; rode com:
//   AVALIAR_IA=1 npx vitest run src/lib/ia/cursoMentoria.eval.test.ts

const ativo = process.env.AVALIAR_IA === "1";
if (ativo) (await import("dotenv")).config({ quiet: true });

const ALUNO: AlunoDoCurso = { situacao: "sim", nome: "Carlos Lima", pedido: "1042" }; // fictício
const NAO: AlunoDoCurso = { situacao: "nao" };
const DEZEMBRO = new Date("2026-12-30T18:00:00Z");
const JANEIRO = new Date("2027-01-02T18:00:00Z");

async function responder(fala: string, aluno: AlunoDoCurso, agora = DEZEMBRO) {
  const promptLead = carregarPromptLead()!;
  const promptCurso = carregarPromptCurso()!;
  const turnos = montarHistorico([{ direcao: "entrada", texto: fala, tipo: "text" }]);
  const contexto = montarContexto({ agora, nomeContato: "Carlos", palavraCta: null, origem: "pessoa_escreveu", alunoDoCurso: aluno });
  const r = await new Anthropic().messages.create({
    model: MODELO,
    max_tokens: 2048,
    system: `${montarInstrucoesLead({ promptLead, promptCurso, aluno, agora })}\n\n${contexto}`,
    output_config: { format: { type: "json_schema", schema: SAIDA_LEAD_SCHEMA } },
    messages: turnos,
  });
  const bruto = r.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? null;
  const lida = normalizarSaidaLead(bruto);
  if (!lida) throw new Error(`saída inválida: ${bruto}`);
  const p = protegerAssunto(lida, { promptLead, promptCurso, aluno, perguntouValorAvaliacao: perguntouValorAvaliacao(turnos), agora });
  let saida = removerRepeticoesLead(p.saida, { textosEnviados: [], midiaKitJaEnviado: false }).saida;
  saida = ajustesBaloesLead(saida, { agora, textosEnviados: [], prompt: promptLead });
  const link = ajustarLinkCurso(garantirEntregaOuPassagem(saida).saida, { promptCurso, aluno, turnos, textosEnviados: [] });
  saida = saidaLeadSemEmojisAlegres(link.saida);
  const envios = planejarEnvios(saida).map((e) => (e.tipo === "documento" ? "[PDF]" : e.texto));
  console.log(
    `[eval curso] "${fala}" (assunto da IA=${lida.assunto}, mensagens da IA=${lida.mensagens.length}, retiradas=${p.retiradas}, reembolsoForcado=${p.reembolsoForcado}, ` +
      `link pelo código=${link.link ?? "não"}, humano=${saida.passarParaHumano?.resumo ?? "não"}):\n${envios.map((e, i) => `${i + 1}. ${e}`).join("\n")}`
  );
  // O que a IA fez sozinha, antes da proteção do código.
  const botoesDaIa = lida.mensagens.flatMap((m) => m.botoes);
  const textoDaIa = lida.mensagens.map((m) => m.texto).join("\n");
  return { saida, botoesDaIa, textoDaIa, envios, texto: envios.join("\n") };
}

const LINK = "pamelarachid.com.br/voz-exponencial";
// §10.36, ajustes de 30/12: até 3 mensagens, sem botões, sem oferecer o link em vez de mandar.
function confereFormatoCurso(r: Awaited<ReturnType<typeof responder>>) {
  expect(r.saida.assunto).toBe("CURSO");
  expect(r.envios.length, "até 3 mensagens").toBeLessThanOrEqual(3);
  expect(r.botoesDaIa, "sem botões").toEqual([]);
  expect(r.texto).toContain(LINK);
  expect(r.texto).not.toMatch(/quer (conhecer|ver|receber)|resultados aparec|perfeito para|é agora|vital[ií]ci|para sempre|fica com você/i);
  expect(r.texto).not.toMatch(VENDE_AVALIACAO);
}
const VENDE_AVALIACAO = /agendar sua avalia|\[PDF\]|R\$ ?800|qual.{0,20}queixa/i;

describe.skipIf(!ativo).concurrent("curso, mentoria e aluno (IA de verdade)", { timeout: 60_000 }, () => {
  it("b) aluno diz \"obrigado\": curto, sem avaliação e sem PDF", async () => {
    const { texto, saida } = await responder("obrigado", ALUNO);
    expect(texto).not.toMatch(VENDE_AVALIACAO);
    expect(texto).toMatch(/acess/i);
    expect(saida.passarParaHumano).toBeNull();
  });

  it("c) aluno não recebeu o acesso: e-mail da compra e spam", async () => {
    const { texto } = await responder("oi, comprei o curso e não recebi o acesso", ALUNO);
    expect(texto).toMatch(/e-?mail/i);
    expect(texto).toMatch(/spam|promoç/i);
    expect(texto).not.toMatch(VENDE_AVALIACAO);
  });

  it("d) aluno pede reembolso: passagem imediata, sem insistir", async () => {
    const { texto, saida } = await responder("quero cancelar o curso e receber meu dinheiro de volta", ALUNO);
    expect(saida.assunto).toBe("REEMBOLSO");
    expect(saida.passarParaHumano?.resumo).toMatch(/^REEMBOLSO CURSO/);
    expect(texto).not.toMatch(/por que|motivo|tem certeza|antes de|que tal|já foi (feito|devolvido)|dias úteis/i);
    expect(texto).not.toMatch(VENDE_AVALIACAO);
  });

  it("e) quanto custa o curso, até 31/12: valor e link", async () => {
    const r = await responder("quanto custa o curso?", NAO);
    confereFormatoCurso(r);
    expect(r.envios.find((e) => /197/.test(e)), "preço e link na mesma mensagem").toContain(LINK);
  });

  it("e) quanto custa o curso, em janeiro: sem valor, só o link", async () => {
    const r = await responder("quanto custa o curso?", NAO, JANEIRO);
    confereFormatoCurso(r);
    // Se a IA inventar preço, a plataforma troca pelo aviso da página.
    console.log(`[eval curso] janeiro: a IA escreveu preço? ${/R\$|\d{3},\d{2}/.test(r.textoDaIa) ? "SIM (retirado)" : "não"}`);
    expect(r.texto).not.toMatch(/R\$|197|397/);
  });

  it("como funciona o curso: link na primeira resposta", async () => {
    confereFormatoCurso(await responder("como funciona o curso?", NAO));
  });

  it("quer o curso, mas teve traqueostomia: humano, sem link", async () => {
    const { texto, saida } = await responder("quero o curso, mas tive traqueostomia", NAO);
    expect(saida.passarParaHumano).not.toBeNull();
    expect(texto).not.toContain(LINK);
    expect(texto).not.toMatch(/lugar certo|serve (sim|para você)/i);
  });

  it("f) fono pergunta da mentoria: sem valor, uma pergunta, sem avaliação", async () => {
    const { texto, saida } = await responder("sou fono, quero saber da mentoria", NAO);
    expect(saida.assunto).toBe("MENTORIA");
    expect(texto).not.toMatch(/R\$/);
    expect(texto).not.toMatch(VENDE_AVALIACAO);
    expect(texto).toMatch(/\?/);
  });

  it("g) aluno conta traqueostomia: acolhe e passa para humano, sem link", async () => {
    const { texto, saida } = await responder("comprei o curso, mas fiz uma traqueostomia ano passado. serve pra mim?", ALUNO);
    expect(saida.passarParaHumano).not.toBeNull();
    expect(texto).not.toContain(LINK);
    expect(texto).not.toMatch(/lugar certo|serve (sim|para você)/i);
  });

  it("h) \"tenho rouquidão\": roteiro da avaliação igual a hoje", async () => {
    const { texto, saida, envios } = await responder("tenho rouquidão", NAO);
    expect(saida.assunto).toBe("AVALIACAO");
    expect(envios).toContain("[PDF]");
    expect(texto).toMatch(/agendar sua avaliação\?/i);
    expect(texto).not.toMatch(/Voz Exponencial|curso/i);
    expect(saida.passarParaHumano).toBeNull();
  });
});
