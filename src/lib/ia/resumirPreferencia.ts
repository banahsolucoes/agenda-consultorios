import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { MODELO } from "@/lib/ia/responderWhatsapp";

// Modo REAGENDAMENTO da confirmação do dia (ARCHITECTURE.md §10.18): a IA só
// resume a preferência de dia/período para o aviso à equipe. As falas para o
// paciente são textos fixos (confirmacaoDia.ts). Nunca lança: qualquer erro
// devolve null e o aviso sai com a mensagem original.

export const CAMINHO_PROMPT_REAGENDAMENTO = "src/lib/whatsapp/prompts/reagendamento-consultorio.md";

const ANTHROPIC_TIMEOUT_MS = 20_000;

const SCHEMA = {
  type: "object",
  properties: {
    preferencia: { anyOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["preferencia"],
  additionalProperties: false,
} as const;

let promptEmCache: string | null = null;

function carregarPrompt(): string | null {
  if (promptEmCache) return promptEmCache;
  try {
    promptEmCache = readFileSync(path.join(process.cwd(), CAMINHO_PROMPT_REAGENDAMENTO), "utf8");
    return promptEmCache;
  } catch (erro) {
    console.error(
      `[reagendamento ia] não foi possível ler ${CAMINHO_PROMPT_REAGENDAMENTO}:`,
      erro instanceof Error ? erro.message : "erro desconhecido"
    );
    return null;
  }
}

// Saída do modelo → preferência (texto curto) ou null.
export function lerSaidaPreferencia(bruto: string | null): string | null {
  if (!bruto) return null;
  try {
    const json = JSON.parse(bruto) as { preferencia?: unknown };
    if (typeof json?.preferencia !== "string") return null;
    const p = json.preferencia.trim();
    return p ? p.slice(0, 300) : null;
  } catch {
    return null;
  }
}

export async function resumirPreferenciaReagendamento(textos: string[]): Promise<string | null> {
  const conteudo = textos.map((t) => t.trim()).filter(Boolean).join("\n");
  if (!conteudo) return null;
  const prompt = carregarPrompt();
  if (!prompt) return null;
  try {
    const client = new Anthropic({ timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 1 });
    const response = await client.messages.create({
      model: MODELO,
      max_tokens: 300,
      system: prompt,
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: `Mensagens da pessoa:\n${conteudo}` }],
    });
    const bloco = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    return lerSaidaPreferencia(bloco?.text ?? null);
  } catch (erro) {
    console.error("[reagendamento ia] falha na API da Anthropic:", erro instanceof Error ? erro.message : "erro desconhecido");
    return null;
  }
}
