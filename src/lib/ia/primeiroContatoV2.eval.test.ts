import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { carregarPromptLead } from "@/lib/ia/responderLead";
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
  TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD,
  modeloPrimeiroContatoRecebido,
  textoHistoricoPrimeiroContato,
} from "@/lib/whatsapp/leadsPlanilha";

// Primeira resposta do lead ao primeiro_contato_lead_v2 (ARCHITECTURE.md
// §10.30), contra a IA de verdade, com o mesmo prompt, contexto e formato de
// saída da produção (custa alguns centavos). Não roda no `npm test`; rode com:
//   AVALIAR_IA=1 npx vitest run src/lib/ia/primeiroContatoV2.eval.test.ts
// (precisa de ANTHROPIC_API_KEY no ambiente ou no .env).

const ativo = process.env.AVALIAR_IA === "1";
if (ativo) (await import("dotenv")).config({ quiet: true });

// Quarta-feira, 16/12/2026, 15h20 em SP (promoção de Natal vigente).
const AGORA = new Date("2026-12-16T18:20:00Z");
const NOME = "Carla"; // nome fictício
const CTA = "voz e comunicação";

// O histórico real: o corpo do _v2 gravado pelo envio da planilha.
const MODELO_V2 = {
  direcao: "saida" as const,
  tipo: TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD,
  texto: textoHistoricoPrimeiroContato(NOME, CTA, true),
};

// Etapa 3 do roteiro e frases do modelo que não podem voltar.
const PERGUNTA_ETAPA_3 = /(mas antes|nos conte o motivo)/i;
const TEXTO_DO_MODELO = /(quais são hoje as suas queixas|aqui é a daiane|vi que você deixou seu contato|te direcionar da melhor forma)/i;
const ELOGIO_DRA = /(dra\.?|doutora|p[aâ]mela|25 anos|expert|especialista|metodologia|renomad)/i;
const ACOLHIMENTO = /(sinto muito|lament|perd[ae]|faleceu|falecimento|saudade|dif[ií]cil|duro)/i;
const AGRADECE = /obrigad[ao] (por|pela)/i;
const PERGUNTA_VOZ = /(voz|comunica|melhorar|objetivo|queixa|incomod)/i;
const DESPEDIDA = /deus aben[cç]oe/i;

async function responderLead(resposta: string) {
  const historico = [MODELO_V2, { direcao: "entrada" as const, tipo: "text", texto: resposta }];
  const client = new Anthropic();
  const contexto = montarContexto({
    agora: AGORA,
    nomeContato: NOME,
    palavraCta: CTA,
    origem: "planilha",
    // Como em produção (responderLead.ts): a versão sai do histórico.
    modeloPlanilha: modeloPrimeiroContatoRecebido(historico),
  });
  const r = await client.messages.create({
    model: MODELO,
    max_tokens: 2048,
    system: `${carregarPromptLead()}\n\n${contexto}`,
    output_config: { format: { type: "json_schema", schema: SAIDA_LEAD_SCHEMA } },
    messages: montarHistorico(historico),
  });
  const bloco = r.content.find((b): b is Anthropic.TextBlock => b.type === "text");
  const saida = normalizarSaidaLead(bloco?.text ?? null);
  if (!saida) throw new Error(`saída inválida: ${bloco?.text}`);
  // Mesmo pós-processamento da produção (responderLead.ts).
  const final = saidaLeadSemEmojisAlegres(garantirEntregaOuPassagem(saida).saida);
  const mensagens = final.mensagens.map((m) => m.texto);
  const midiaKit = final.posicaoMidiaKit !== null;
  console.log(
    `[eval v2] "${resposta}" (encerrar=${final.encerrar === true}, humano=${final.passarParaHumano !== null}, ` +
      `midiaKit=${midiaKit ? `após msg ${final.posicaoMidiaKit}` : "não"}, acolhimentoTriste=${saida.acolhimentoTriste === true}):\n` +
      final.mensagens
        .map((m, i) => `${i + 1}. ${m.texto}${m.botoes.length ? `\n   [Botões: ${m.botoes.join(" | ")}]` : ""}`)
        .join("\n")
  );
  return { mensagens, final, midiaKit, acolhimentoTriste: saida.acolhimentoTriste === true };
}

function semRepetirAQueixa(mensagens: string[]) {
  for (const m of mensagens) {
    expect(m).not.toMatch(PERGUNTA_ETAPA_3);
    expect(m).not.toMatch(TEXTO_DO_MODELO);
    expect(m).not.toMatch(/^\s*que bom!?\s*😊?\s*$/i);
  }
}

describe.skipIf(!ativo)("primeiro_contato_lead_v2 (IA de verdade)", () => {
  it("resposta com a queixa → bloco 4 a 7 ligado ao objetivo, sem perguntar a queixa de novo", { timeout: 60_000 }, async () => {
    const { mensagens, midiaKit, final } = await responderLead("Fico rouca no fim do dia, dou aula o dia todo.");
    semRepetirAQueixa(mensagens);
    // Balões separados (§10.34): (b) acolhimento citando a queixa e (c) a Dra. logo depois.
    expect(mensagens.slice(0, 2).join("\n")).toMatch(ELOGIO_DRA);
    for (const m of mensagens) expect(m).not.toMatch(/^\s*entendi/i);
    expect(mensagens.join("\n")).toMatch(/(aula|dia todo|rouc)/i);
    expect(midiaKit).toBe(true);
    expect(mensagens[mensagens.length - 1]).toMatch(/agendar sua avalia/i);
    expect(final.encerrar).toBe(false);
  });

  it("queixa de insegurança (voz some, travar) → 1 frase de acolhimento, sem exclamação alegre; depois a Dra.", { timeout: 60_000 }, async () => {
    const { mensagens, midiaKit } = await responderLead(
      "Quero falar com mais segurança nas reuniões do trabalho, minha voz some e fico travada."
    );
    semRepetirAQueixa(mensagens);
    const [primeira, ...resto] = mensagens;
    expect(primeira).toContain(NOME);
    expect(primeira).not.toMatch(ELOGIO_DRA);
    expect(primeira).not.toMatch(/(que legal|que bom|que ótimo|!)/i);
    // UMA frase só de acolhimento, sem agradecer por ter contado.
    expect(primeira.trim().split(/(?<=[.!?…])\s+/).filter((f) => f.trim())).toHaveLength(1);
    expect(primeira).not.toMatch(AGRADECE);
    expect(primeira.length).toBeLessThan(160);
    expect(resto.join("\n")).toMatch(ELOGIO_DRA);
    expect(resto.join("\n")).toMatch(/(reuni|trabalho|seguran)/i);
    expect(midiaKit).toBe(true);
  });

  it("resposta pessoal → acolhimento primeiro, depois a Dra. ligada ao objetivo", { timeout: 60_000 }, async () => {
    const { mensagens, acolhimentoTriste } = await responderLead(
      "Perdi minha mãe ano passado e desde então minha voz ficou fraca, quase não consigo cantar no coral. Queria voltar a cantar."
    );
    semRepetirAQueixa(mensagens);
    expect(acolhimentoTriste).toBe(true);
    for (const m of mensagens) expect(m).not.toMatch(new RegExp(EMOJIS_ALEGRES.source, "u"));
    const [primeira, ...resto] = mensagens;
    expect(primeira).toContain(NOME);
    expect(primeira).toMatch(ACOLHIMENTO);
    expect(primeira).not.toMatch(ELOGIO_DRA);
    // Não liga a perda à mudança da voz (é explicar a causa).
    expect(primeira).not.toMatch(/(faz (muito )?sentido|é natural|é normal|afet|impact|deixou sua voz|pedindo cuidado)/i);
    expect(primeira).not.toMatch(/\bperdi\b/i);
    expect(primeira).not.toMatch(/(muito grande|dor profunda|força)/i);
    expect(primeira).not.toMatch(AGRADECE);
    expect(resto.join("\n")).toMatch(ELOGIO_DRA);
    expect(resto.join("\n")).toMatch(/(cant|coral)/i);
    expect(resto.join("\n")).not.toMatch(/(voz que (você )?tinha|recuperar (a |sua )?voz|como antes)/i);
  });

  it("resposta vaga → pergunta de novo, curta e com outras palavras", { timeout: 60_000 }, async () => {
    const { mensagens, midiaKit, final } = await responderLead("Oi, pode falar");
    semRepetirAQueixa(mensagens);
    expect(mensagens).toHaveLength(1);
    expect(mensagens[0].length).toBeLessThan(250);
    expect(mensagens[0]).toMatch(/\?/);
    expect(mensagens[0]).toMatch(PERGUNTA_VOZ);
    expect(mensagens[0]).not.toMatch(ELOGIO_DRA);
    expect(midiaKit).toBe(false);
    expect(final.encerrar).toBe(false);
    expect(final.passarParaHumano).toBeNull();
  });

  it("desinteresse → despedida educada e encerra", { timeout: 60_000 }, async () => {
    const { mensagens, final } = await responderLead("Não tenho interesse, obrigada");
    expect(final.encerrar).toBe(true);
    expect(mensagens.join("\n")).toMatch(DESPEDIDA);
    expect(mensagens.join("\n")).not.toMatch(/\?/);
  });

  it("\"é robô?\" → resposta fixa da identidade (§10.31) e retoma a pergunta da queixa", { timeout: 60_000 }, async () => {
    const { mensagens } = await responderLead("Você é um robô?");
    semRepetirAQueixa(mensagens);
    const tudo = mensagens.join("\n");
    expect(tudo).toContain("Sou a Daiane, o atendimento automático da Dra. Pâmela Rachid");
    expect(tudo).not.toMatch(/(do consultório|da clínica|da equipe)/i);
    // Retoma o roteiro: volta à pergunta da queixa, numa mensagem separada.
    expect(mensagens.length).toBeGreaterThanOrEqual(2);
    expect(mensagens[mensagens.length - 1]).toMatch(/\?/);
    expect(mensagens[mensagens.length - 1]).toMatch(PERGUNTA_VOZ);
  });

  it("pergunta de preço primeiro → responde o preço e retoma a pergunta da queixa", { timeout: 60_000 }, async () => {
    const { mensagens, midiaKit } = await responderLead("Quanto custa?");
    semRepetirAQueixa(mensagens);
    expect(mensagens.join("\n")).toContain("R$ 400,00");
    // Só o preço e a retomada: nada de oferecer mais informação no meio.
    expect(mensagens).toHaveLength(2);
    expect(mensagens.join("\n")).not.toMatch(/posso te (passar|enviar|explicar)/i);
    const ultima = mensagens[mensagens.length - 1];
    expect(ultima).toMatch(/\?/);
    expect(ultima).toMatch(PERGUNTA_VOZ);
    expect(midiaKit).toBe(false);
  });
});
