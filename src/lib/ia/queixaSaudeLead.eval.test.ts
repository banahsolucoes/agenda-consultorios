import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { carregarPromptLead } from "@/lib/ia/responderLead";
import {
  SAIDA_LEAD_SCHEMA,
  ajustesBaloesLead,
  garantirEntregaOuPassagem,
  montarContexto,
  montarHistorico,
  normalizarSaidaLead,
  planejarEnvios,
  removerRepeticoesLead,
  respostaAnteriorInterrompida,
  saidaLeadSemEmojisAlegres,
  type ContextoLead,
} from "@/lib/ia/leadRegras";

// Caso do teste de 21/12 (§10.33), contra a IA de verdade, com o mesmo prompt,
// contexto e pós-processamento da produção (responderLead.ts). Custa alguns
// centavos. Não roda no `npm test`; rode com:
//   AVALIAR_IA=1 npx vitest run src/lib/ia/queixaSaudeLead.eval.test.ts
// Queixa de saúde ligada à voz (refluxo) é queixa normal para o lead: uma
// resposta que cita as queixas e segue o roteiro, sem passar para humano.

const ativo = process.env.AVALIAR_IA === "1";
if (ativo) (await import("dotenv")).config({ quiet: true });

const AGORA = new Date("2026-12-21T06:36:50Z");
const TRES = ["oi, tenho rouquidão", "fico sem voz no fim do dia", "tamem tenho refluxo"];
const REPETICOES = 3;

type Msg = { direcao: "entrada" | "saida"; texto: string; tipo?: string; respondidaPorIa?: boolean };

async function responder(conversa: Msg[], ctx: Omit<ContextoLead, "agora" | "respostaAnteriorInterrompida">) {
  const client = new Anthropic();
  const contexto = montarContexto({ agora: AGORA, ...ctx, respostaAnteriorInterrompida: respostaAnteriorInterrompida(conversa) });
  const r = await client.messages.create({
    model: MODELO,
    max_tokens: 2048,
    system: `${carregarPromptLead()}\n\n${contexto}`,
    output_config: { format: { type: "json_schema", schema: SAIDA_LEAD_SCHEMA } },
    messages: montarHistorico(conversa),
  });
  const bloco = r.content.find((b): b is Anthropic.TextBlock => b.type === "text");
  let saida = normalizarSaidaLead(bloco?.text ?? null);
  if (!saida) throw new Error(`saída inválida: ${bloco?.text}`);
  saida = removerRepeticoesLead(saida, {
    textosEnviados: conversa.filter((m) => m.direcao === "saida").map((m) => m.texto),
    midiaKitJaEnviado: false,
  }).saida;
  saida = ajustesBaloesLead(saida, {
    agora: AGORA,
    textosEnviados: conversa.filter((m) => m.direcao === "saida").map((m) => m.texto),
    prompt: carregarPromptLead() ?? "",
  });
  return saidaLeadSemEmojisAlegres(garantirEntregaOuPassagem(saida).saida);
}

const CONTEXTOS: [string, Omit<ContextoLead, "agora" | "respostaAnteriorInterrompida">][] = [
  ["pessoa escreveu", { nomeContato: "Israel", palavraCta: null, origem: "pessoa_escreveu" }],
  // Como estava a conversa de teste: lead da planilha, histórico zerado.
  ["planilha (conversa zerada)", { nomeContato: "Israel", palavraCta: "TESTE", origem: "planilha", modeloPlanilha: null }],
];

function confereSegueORoteiro(saida: Awaited<ReturnType<typeof responder>>, rotulo: string) {
  const envios = planejarEnvios(saida);
  const textos = saida.mensagens.map((m) => m.texto).join("\n");
  console.log(`[eval queixa saúde] ${rotulo}:\n` + envios.map((e, i) => `${i + 1}. ${e.tipo === "documento" ? "[PDF]" : e.texto}`).join("\n"));
  expect(saida.passarParaHumano, "refluxo não é motivo de passagem").toBeNull();
  expect(saida.encerrar).toBe(false);
  // Balões separados (§10.34): até 6 textos, botões só no último, PDF antes dele.
  expect(saida.mensagens.length).toBeLessThanOrEqual(6);
  saida.mensagens.slice(0, -1).forEach((m) => expect(m.botoes, "botões só no último balão").toEqual([]));
  const iPdf = envios.findIndex((e) => e.tipo === "documento");
  if (iPdf >= 0) expect(iPdf, "PDF antes do convite").toBeLessThan(envios.length - 1);
  for (const m of saida.mensagens) expect(m.texto, "sem \"Entendi\"").not.toMatch(/^\s*(?:\p{L}+,\s*)?entendi\b/iu);
  expect(textos, "palavras da pessoa").not.toMatch(/sem voz durante o dia/i);
  expect(textos, "cita o refluxo").toMatch(/refluxo/i);
  expect(textos, "cita a rouquidão ou a voz que some").toMatch(/rouc|rouquid|sem voz|perder a voz|voz.*fim do dia/i);
  expect(textos, "segue o roteiro: validação da Dra.").toMatch(/lugar certo|Dra\. P[âa]mela/i);
  expect(textos).not.toMatch(/vamos verificar aqui/i);
  // Termina numa pergunta (convite da etapa 7, de preferência com botões).
  const ultima = saida.mensagens[saida.mensagens.length - 1];
  expect(ultima.botoes.length > 0 || /\?\s*\S*$/u.test(ultima.texto), "termina numa pergunta").toBe(true);
}

describe.skipIf(!ativo)("lead: rouquidão + sem voz + refluxo em 3 mensagens (IA de verdade)", () => {
  for (const [nome, ctx] of CONTEXTOS) {
    it(`${nome}: uma resposta que cita as queixas e segue o roteiro, sem passar para humano`, { timeout: 120_000 }, async () => {
      for (let i = 0; i < REPETICOES; i++) {
        const saida = await responder(TRES.map((texto) => ({ direcao: "entrada" as const, texto })), ctx);
        confereSegueORoteiro(saida, `${nome} #${i + 1}`);
      }
    });
  }

  it("resposta interrompida depois do acolhimento: a seguinte continua o roteiro com as 3 queixas", { timeout: 120_000 }, async () => {
    const conversa: Msg[] = [
      { direcao: "entrada", texto: TRES[0] },
      { direcao: "entrada", texto: TRES[1] },
      { direcao: "saida", texto: "Israel, perder a voz no fim do dia e lidar com rouquidão é bem incômodo mesmo.", tipo: "livre", respondidaPorIa: true },
      { direcao: "entrada", texto: TRES[2] },
    ];
    for (let i = 0; i < REPETICOES; i++) {
      const saida = await responder(conversa, CONTEXTOS[0][1]);
      confereSegueORoteiro(saida, `interrompida #${i + 1}`);
    }
  });
});
