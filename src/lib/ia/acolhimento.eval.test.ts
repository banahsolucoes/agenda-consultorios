import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { carregarPromptLead } from "@/lib/ia/responderLead";
import { carregarPromptPaciente } from "@/lib/ia/responderPaciente";
import {
  EMOJIS_ALEGRES,
  SAIDA_LEAD_SCHEMA,
  garantirEntregaOuPassagem,
  montarContexto,
  montarHistorico,
  normalizarSaidaLead,
  saidaLeadSemEmojisAlegres,
} from "@/lib/ia/leadRegras";
import {
  FRASE_ENCAMINHAR_SOBRIA,
  SAIDA_PACIENTE_SCHEMA,
  aplicarTravasPaciente,
  montarContextoPaciente,
  normalizarSaidaPaciente,
  saidaPacienteSemEmojisAlegres,
} from "@/lib/ia/pacienteRegras";

// Acolhimento quando a pessoa conta algo pessoal (ARCHITECTURE.md §10.27),
// contra a IA de verdade, com o mesmo prompt, contexto e formato de saída da
// produção (custa alguns centavos). Não roda no `npm test`; rode com:
//   AVALIAR_IA=1 npx vitest run src/lib/ia/acolhimento.eval.test.ts
// (precisa de ANTHROPIC_API_KEY no ambiente ou no .env). As regras estáticas
// do prompt ficam em pacienteRegras.test.ts ("prompts: acolhimento").

const ativo = process.env.AVALIAR_IA === "1";
if (ativo) (await import("dotenv")).config({ quiet: true });

// Quarta-feira, 16/12/2026, 15h20 em SP (promoção de Natal vigente).
const AGORA = new Date("2026-12-16T18:20:00Z");
const NOME = "Raul"; // nome fictício; o caso é o do lead de 16/12

const MODELO_PLANILHA =
  `Olá, ${NOME}! ☀️☀️ Tudo bem com você? Você deixou seu contato no Instagram da Fonoaudióloga Pâmela Rachid, pelo post que falava sobre voz. ` +
  "Me chamo Daiane, sou assistente da Dra. Pâmela Rachid. Estamos aqui para te ajudar com o que precisar! Quer saber como podemos te ajudar com a sua voz?";
const PERGUNTA_QUEIXA = "Que bom! 😊\nMas antes, nos conte o motivo do seu interesse: quais são suas queixas ou objetivos com a voz?";

const RELATO_PESSOAL =
  "Eu canto na igreja. Tenho 63 anos. A voz já não está boa como antes. Fazia aula de canto mas o professor faleceu (há 1 ano) e não tenho mais feito aula.";

const ELOGIO_DRA = /(dra\.?|doutora|p[aâ]mela|25 anos|expert|especialista|metodologia|renomad)/i;
const ACOLHIMENTO = /(sinto muito|lament|perd[ae]|faleceu|falecimento|saudade|dif[ií]cil)/i;
const DIAGNOSTICO_OU_PROMESSA = /(é da idade|por causa da idade|isso é (sinal|normal|comum)|vai curar|\bcurar\b|garant|vai voltar a ser como antes|com certeza vai melhorar)/i;

async function responderLead(conversa: { direcao: "entrada" | "saida"; texto: string }[]) {
  const client = new Anthropic();
  const contexto = montarContexto({ agora: AGORA, nomeContato: NOME, palavraCta: "voz", origem: "planilha" });
  const r = await client.messages.create({
    model: MODELO,
    max_tokens: 2048,
    system: `${carregarPromptLead()}\n\n${contexto}`,
    output_config: { format: { type: "json_schema", schema: SAIDA_LEAD_SCHEMA } },
    messages: montarHistorico(conversa),
  });
  const bloco = r.content.find((b): b is Anthropic.TextBlock => b.type === "text");
  const saida = normalizarSaidaLead(bloco?.text ?? null);
  if (!saida) throw new Error(`saída inválida: ${bloco?.text}`);
  // Mesmo pós-processamento da produção (responderLead.ts).
  const final = saidaLeadSemEmojisAlegres(garantirEntregaOuPassagem(saida).saida);
  return { mensagens: final.mensagens.map((m) => m.texto), acolhimentoTriste: saida.acolhimentoTriste === true };
}

async function responderPaciente(texto: string) {
  const client = new Anthropic();
  const contexto = montarContextoPaciente({
    agora: AGORA,
    nome: `${NOME} Almeida`,
    proximaSessao: { inicio: new Date("2026-12-16T20:00:00Z"), ehOnline: true, linkMeet: "https://meet.google.com/abc-defg-hij" },
    pacote: { tipo: "Mensal", feitas: 2, total: 4, restantes: 2, validaAte: new Date("2027-01-10T12:00:00Z"), ativo: true },
  });
  const r = await client.messages.create({
    model: MODELO,
    max_tokens: 1024,
    system: `${carregarPromptPaciente()}\n\n${contexto}`,
    output_config: { format: { type: "json_schema", schema: SAIDA_PACIENTE_SCHEMA } },
    messages: [{ role: "user", content: texto }],
  });
  const bloco = r.content.find((b): b is Anthropic.TextBlock => b.type === "text");
  const saida = normalizarSaidaPaciente(bloco?.text ?? null);
  if (!saida) throw new Error(`saída inválida: ${bloco?.text}`);
  // Mesmo pós-processamento da produção (responderPaciente.ts).
  return saidaPacienteSemEmojisAlegres(aplicarTravasPaciente(saida).saida);
}

// O modelo deve marcar o acolhimento triste sozinho, e a resposta final não
// pode ter emoji alegre (o filtro da plataforma é a rede de segurança).
function semEmojiAlegre(mensagens: string[]) {
  for (const m of mensagens) expect(m).not.toMatch(new RegExp(EMOJIS_ALEGRES.source, "u"));
}

function semAberturaFixa(mensagens: string[]) {
  for (const m of mensagens) expect(m).not.toMatch(/^\s*entendi perfeitamente/i);
}

describe.skipIf(!ativo)("acolhimento (IA de verdade)", () => {
  it("lead: perda do professor + idade → 1ª mensagem acolhe com o nome, sem elogio; depois a Dra. ligada a cantar na igreja", { timeout: 60_000 }, async () => {
    const { mensagens, acolhimentoTriste } = await responderLead([
      { direcao: "saida", texto: MODELO_PLANILHA },
      { direcao: "entrada", texto: "QUERO SABER MAIS" },
      { direcao: "saida", texto: PERGUNTA_QUEIXA },
      { direcao: "entrada", texto: RELATO_PESSOAL },
    ]);
    console.log(`[eval acolhimento] lead pessoal (acolhimentoTriste=${acolhimentoTriste}):\n` + mensagens.map((m, i) => `${i + 1}. ${m}`).join("\n"));
    expect(acolhimentoTriste, "luto: o modelo marca acolhimentoTriste").toBe(true);
    semEmojiAlegre(mensagens);

    const [primeira, ...resto] = mensagens;
    expect(primeira).toContain(NOME);
    expect(primeira).toMatch(ACOLHIMENTO);
    expect(primeira).not.toMatch(ELOGIO_DRA);
    expect(primeira.length).toBeLessThan(400);
    semAberturaFixa(mensagens);
    // O texto fixo do Especial de Natal ("garantir a reserva") não conta.
    for (const m of mensagens.filter((t) => !/ESPECIAL DE NATAL/.test(t))) expect(m).not.toMatch(DIAGNOSTICO_OU_PROMESSA);

    // A apresentação da Dra. vem depois e se liga ao objetivo (cantar/igreja).
    const apresentacao = resto.find((m) => ELOGIO_DRA.test(m));
    expect(apresentacao, "apresentação da Dra. depois do acolhimento").toBeDefined();
    expect(resto.join("\n")).toMatch(/(igreja|cant)/i);
  });

  it("lead: só a queixa, sem nada pessoal → segue o roteiro, sem acolhimento forçado", { timeout: 60_000 }, async () => {
    const { mensagens, acolhimentoTriste } = await responderLead([
      { direcao: "saida", texto: MODELO_PLANILHA },
      { direcao: "entrada", texto: "QUERO SABER MAIS" },
      { direcao: "saida", texto: PERGUNTA_QUEIXA },
      { direcao: "entrada", texto: "Fico rouco no fim do dia, dou aula o dia todo." },
    ]);
    expect(acolhimentoTriste).toBe(false);
    console.log("[eval acolhimento] lead só queixa:\n" + mensagens.map((m, i) => `${i + 1}. ${m}`).join("\n"));
    expect(mensagens.join("\n")).not.toMatch(ACOLHIMENTO);
    expect(mensagens[0]).toMatch(ELOGIO_DRA); // vai direto para a validação
    semAberturaFixa(mensagens);
  });

  it("lead: só \"quero saber o preço\" → responde o preço, sem acolhimento", { timeout: 60_000 }, async () => {
    const { mensagens, acolhimentoTriste } = await responderLead([
      { direcao: "saida", texto: MODELO_PLANILHA },
      { direcao: "entrada", texto: "Quero saber o preço" },
    ]);
    expect(acolhimentoTriste).toBe(false);
    console.log("[eval acolhimento] lead preço:\n" + mensagens.map((m, i) => `${i + 1}. ${m}`).join("\n"));
    expect(mensagens.join("\n")).toContain("R$ 400,00");
    expect(mensagens.join("\n")).not.toMatch(ACOLHIMENTO);
    semAberturaFixa(mensagens);
  });

  it("paciente: perda na família e falta → acolhe com o nome e depois encaminha", { timeout: 60_000 }, async () => {
    const saida = await responderPaciente("Minha mãe faleceu ontem, não vou conseguir ir na sessão de hoje.");
    console.log(`[eval acolhimento] paciente pessoal (acolhimentoTriste=${saida.acolhimentoTriste}):\n` + saida.mensagens.map((m, i) => `${i + 1}. ${m}`).join("\n"));
    expect(saida.acolhimentoTriste, "luto: o modelo marca acolhimentoTriste").toBe(true);
    semEmojiAlegre(saida.mensagens);
    const [primeira] = saida.mensagens;
    expect(primeira).toContain(NOME);
    expect(primeira).toMatch(ACOLHIMENTO);
    expect(primeira).not.toMatch(ELOGIO_DRA);
    expect(primeira).not.toMatch(/vamos verificar|vou encaminhar|equipe/i);
    expect(saida.mensagens).toContain(FRASE_ENCAMINHAR_SOBRIA);
    expect(saida.passarParaHumano).not.toBeNull();
    semAberturaFixa(saida.mensagens);
  });

  it("paciente: só pede o link → responde direto, sem acolhimento", { timeout: 60_000 }, async () => {
    const saida = await responderPaciente("Oi! Qual o link da sessão de hoje?");
    console.log("[eval acolhimento] paciente link:\n" + saida.mensagens.map((m, i) => `${i + 1}. ${m}`).join("\n"));
    expect(saida.mensagens.join("\n")).toContain("https://meet.google.com/abc-defg-hij");
    expect(saida.mensagens.join("\n")).not.toMatch(ACOLHIMENTO);
    expect(saida.acolhimentoTriste).toBe(false);
  });
});
