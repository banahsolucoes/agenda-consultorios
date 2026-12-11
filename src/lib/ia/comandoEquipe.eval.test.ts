import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { MODELO } from "@/lib/ia/responderWhatsapp";
import { CAMINHO_PROMPT_COMANDOS } from "@/lib/ia/comandoEquipe";
import { INTERPRETACAO_SCHEMA, normalizarInterpretacao } from "@/lib/whatsapp/comandoEquipe";

// Avaliação do prompt de comandos da equipe contra a IA de verdade (custa
// alguns centavos). Não roda no `npm test`; rode com:
//   AVALIAR_IA=1 npx vitest run src/lib/ia/comandoEquipe.eval.test.ts
// (precisa de ANTHROPIC_API_KEY no ambiente ou no .env)

const ativo = process.env.AVALIAR_IA === "1";
if (ativo) (await import("dotenv")).config({ quiet: true });

const prompt = readFileSync(path.join(process.cwd(), CAMINHO_PROMPT_COMANDOS), "utf8");

async function classificar(texto: string) {
  const client = new Anthropic();
  const r = await client.messages.create({
    model: MODELO,
    max_tokens: 256,
    system: `${prompt}\n\n## Situação\n- Pergunta pendente: não`,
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
const naoComandos = ["bom dia", "obrigada", "vou almoçar", "e a avaliação de hoje?", "a sala 2 está livre amanhã?", "vou entrar no banho e já volto"];

describe.skipIf(!ativo)("prompt comandos-equipe (IA real)", () => {
  it.concurrent.each(comandos)("comando: %s", async (texto, nome) => {
    const i = await classificar(texto);
    expect(i.acao).toBe("AVISAR_NA_SALA");
    expect(i.paciente).toBe(nome);
  }, 30_000);
  it.concurrent.each(naoComandos)("não é comando: %s", async (texto) => {
    expect((await classificar(texto)).acao).toBe("NAO_ENTENDI");
  }, 30_000);
});
