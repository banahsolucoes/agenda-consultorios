import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { CAMINHO_PROMPT_COMANDOS } from "@/lib/ia/comandoEquipe";
import { INTERPRETACAO_SCHEMA, normalizarInterpretacao } from "@/lib/whatsapp/comandoEquipe";
import { blocoCalendario } from "@/lib/whatsapp/consultaEquipe";

// Avaliação do prompt de comandos da equipe contra a IA de verdade (custa
// alguns centavos). Não roda no `npm test`; rode com:
//   AVALIAR_IA=1 npx vitest run src/lib/ia/comandoEquipe.eval.test.ts
// (precisa de ANTHROPIC_API_KEY no ambiente ou no .env)

const ativo = process.env.AVALIAR_IA === "1";
if (ativo) (await import("dotenv")).config({ quiet: true });

const prompt = readFileSync(path.join(process.cwd(), CAMINHO_PROMPT_COMANDOS), "utf8");

// Segunda-feira, 14/12/2026, 15h30 em SP.
const AGORA = new Date("2026-12-14T18:30:00Z");

async function classificar(texto: string) {
  const client = new Anthropic();
  const r = await client.messages.create({
    model: MODELO,
    max_tokens: 256,
    system: `${prompt}\n\n## Situação\n${blocoCalendario(AGORA)}\n- Pergunta pendente: não`,
    output_config: { format: { type: "json_schema", schema: INTERPRETACAO_SCHEMA } },
    messages: [{ role: "user", content: texto }],
  });
  const bloco = r.content.find((b): b is Anthropic.TextBlock => b.type === "text");
  return normalizarInterpretacao(bloco?.text ?? null);
}

const comandos: [string, string | null][] = [
  ["a paciente não está na sala", null],
  ["o paciente não está na sala", null],
  ["O Israel não está na sala", "Israel"],
  ["a Maria não está na sala", "Maria"],
  ["a Fulana não entrou", "Fulana"],
  ["avise a Fulana para entrar", "Fulana"],
  ["chama ela", null],
  ["manda ela entrar", null],
  ["estou esperando a Fulana", "Fulana"],
  ["estou na sala", null],
  ["já estou na sala", null],
  ["avise a paciente que estou na sala", null],
];
// [texto, paciente, atrasoMin]
const atrasos: [string, string | null, number | null][] = [
  ["Avise a Paula, por favor, que estou atrasada 10 minutos", "Paula", 10],
  ["avisa a próxima que vou atrasar uns 15 min", null, 15],
  ["diz pra Paula que atraso 10", "Paula", 10],
  ["fala pra paciente que vou me atrasar meia hora", null, 30],
  ["avisa a Ana que vou atrasar", "Ana", null],
];
// [texto, atrasoMin]
const informesAtraso: [string, number | null][] = [
  ["estou atrasada 10 min", 10],
  ["tô atrasada", null],
  ["vou atrasar uns 15 minutos", 15],
  ["peguei trânsito, vou me atrasar meia hora", 30],
];
const naoComandos = ["vou atrasar pro almoço", "Bom dia, Israel!", "bom dia", "obrigada", "ok", "kkk", "vou almoçar", "a sala 2 está livre amanhã?", "vou entrar no banho e já volto", "hoje tô exausta"];

// [texto, consulta, paciente, data]
const consultas: [string, string, string | null, string | null][] = [
  ["qual o próximo paciente e qual horário?", "PROXIMA_SESSAO", null, null],
  ["quem eu tenho hoje?", "AGENDA_DIA", null, "2026-12-14"],
  ["quem eu tenho amanhã?", "AGENDA_DIA", null, "2026-12-15"],
  ["quem eu tenho na quarta?", "AGENDA_DIA", null, "2026-12-16"],
  ["e a avaliação de hoje?", "AGENDA_DIA", null, "2026-12-14"],
  ["que horas é a sessão da Fulana?", "SESSAO_PACIENTE", "Fulana", null],
  ["quantas sessões a Fulana ainda tem?", "PACOTE_PACIENTE", "Fulana", null],
  ["até quando vale o pacote da Ana Souza?", "PACOTE_PACIENTE", "Ana Souza", null],
  ["a sessão da Fulana é online ou presencial?", "MODALIDADE_PACIENTE", "Fulana", null],
  ["qual o link da Fulana?", "MODALIDADE_PACIENTE", "Fulana", null],
  ["a Fulana confirmou?", "CONFIRMACAO_PACIENTE", "Fulana", null],
];
const pedidosAcao = ["cancela a sessão da Ana", "remarca a Fulana pra quinta às 10h", "confirma a sessão da Bia", "manda o link pra Fulana", "marca a Bia amanhã às 10h"];

describe.skipIf(!ativo)("prompt comandos-equipe (IA real)", () => {
  it.concurrent.each(comandos)("comando: %s", async (texto, nome) => {
    const i = await classificar(texto);
    expect(i.acao).toBe("AVISAR_NA_SALA");
    expect(i.paciente).toBe(nome);
  }, 30_000);
  it.concurrent.each(atrasos)("atraso: %s", async (texto, paciente, atrasoMin) => {
    expect(await classificar(texto)).toMatchObject({ acao: "AVISAR_ATRASO", paciente, atrasoMin });
  }, 30_000);
  it.concurrent.each(informesAtraso)("informe de atraso: %s", async (texto, atrasoMin) => {
    expect(await classificar(texto)).toMatchObject({ acao: "INFORMAR_ATRASO", atrasoMin });
  }, 30_000);
  it.concurrent.each(naoComandos)("não é comando: %s", async (texto) => {
    expect((await classificar(texto)).acao).toBe("NAO_ENTENDI");
  }, 30_000);
  it.concurrent.each(consultas)("consulta: %s", async (texto, consulta, paciente, data) => {
    const i = await classificar(texto);
    expect(i).toMatchObject({ acao: "CONSULTAR", consulta, paciente });
    if (data) expect(i.data).toBe(data);
  }, 30_000);
  it.concurrent.each(pedidosAcao)("pedido de ação: %s", async (texto) => {
    expect((await classificar(texto)).acao).toBe("PEDIDO_ACAO");
  }, 30_000);
});
