import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

// Resposta DIGITADA à confirmação do dia que não casou com a lista fechada
// (ARCHITECTURE.md §10.18): a IA diz se é SIM, NÃO ou outra coisa. Só
// SIM/NÃO com confiança alta seguem o fluxo dos botões; o resto vai para a
// equipe (decidirClassificacao, confirmacaoDia.ts). Nunca lança: qualquer
// erro devolve null (= avisa a equipe, como antes).

// Constante só deste classificador (o resto do projeto usa MODELO, de
// responderWhatsapp.ts).
export const MODELO_CLASSIFICADOR_CONFIRMACAO = "claude-haiku-5-5";

export const CAMINHO_PROMPT_CLASSIFICADOR = "src/lib/whatsapp/prompts/confirmacao-dia-classificador.md";

const ANTHROPIC_TIMEOUT_MS = 20_000;

export type IntencaoClassificada = "SIM" | "NAO" | "OUTRO";
export type ConfiancaClassificada = "alta" | "baixa";

export interface SaidaClassificacao {
  intencao: IntencaoClassificada;
  confianca: ConfiancaClassificada;
}

const SCHEMA = {
  type: "object",
  properties: {
    intencao: { type: "string", enum: ["SIM", "NAO", "OUTRO"] },
    confianca: { type: "string", enum: ["alta", "baixa"] },
  },
  required: ["intencao", "confianca"],
  additionalProperties: false,
} as const;

let promptEmCache: string | null = null;

function carregarPrompt(): string | null {
  if (promptEmCache) return promptEmCache;
  try {
    promptEmCache = readFileSync(path.join(process.cwd(), CAMINHO_PROMPT_CLASSIFICADOR), "utf8");
    return promptEmCache;
  } catch (erro) {
    console.error(
      `[confirmação do dia ia] não foi possível ler ${CAMINHO_PROMPT_CLASSIFICADOR}:`,
      erro instanceof Error ? erro.message : "erro desconhecido"
    );
    return null;
  }
}

// Saída do modelo → objeto validado, ou null.
export function lerSaidaClassificacao(bruto: string | null): SaidaClassificacao | null {
  if (!bruto) return null;
  try {
    const json = JSON.parse(bruto) as { intencao?: unknown; confianca?: unknown };
    const intencao = json?.intencao;
    const confianca = json?.confianca;
    if (intencao !== "SIM" && intencao !== "NAO" && intencao !== "OUTRO") return null;
    if (confianca !== "alta" && confianca !== "baixa") return null;
    return { intencao, confianca };
  } catch {
    return null;
  }
}

export function montarEntradaClassificador(p: {
  textoModelo: string;
  data: string; // "02/12 (quarta-feira)"
  hora: string; // "16h15"
  mensagens: string[];
}): string {
  return [
    `Sessão: dia ${p.data}, às ${p.hora}.`,
    "",
    "Mensagem de confirmação enviada:",
    "<<<",
    p.textoModelo,
    ">>>",
    "",
    "Resposta da pessoa:",
    "<<<",
    p.mensagens.join("\n"),
    ">>>",
  ].join("\n");
}

export async function classificarRespostaConfirmacao(p: {
  textoModelo: string;
  data: string;
  hora: string;
  mensagens: string[];
}): Promise<SaidaClassificacao | null> {
  const mensagens = p.mensagens.map((t) => t.trim()).filter(Boolean);
  if (mensagens.length === 0) return null;
  const prompt = carregarPrompt();
  if (!prompt) return null;
  try {
    const client = new Anthropic({ timeout: ANTHROPIC_TIMEOUT_MS, maxRetries: 1 });
    const response = await client.messages.create({
      model: MODELO_CLASSIFICADOR_CONFIRMACAO,
      max_tokens: 1024,
      system: prompt,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: montarEntradaClassificador({ ...p, mensagens }) }],
    });
    if (response.stop_reason !== "end_turn") {
      console.error("[confirmação do dia ia] resposta incompleta do modelo", { stopReason: response.stop_reason });
      return null;
    }
    const bloco = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
    return lerSaidaClassificacao(bloco?.text ?? null);
  } catch (erro) {
    console.error(
      "[confirmação do dia ia] falha na API da Anthropic:",
      erro instanceof Error ? erro.message : "erro desconhecido"
    );
    return null;
  }
}
