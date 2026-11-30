import { beforeEach, describe, expect, it, vi } from "vitest";

// SDK da Anthropic mockado: nenhum teste chama a API de verdade.
const sdk = vi.hoisted(() => ({ create: vi.fn(), opcoes: [] as unknown[] }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: sdk.create };
    constructor(opcoes: unknown) {
      sdk.opcoes.push(opcoes);
    }
  },
}));

import {
  MODELO_CLASSIFICADOR_CONFIRMACAO,
  classificarRespostaConfirmacao,
  lerSaidaClassificacao,
  montarEntradaClassificador,
} from "./classificarRespostaConfirmacao";

const entrada = {
  textoModelo: "Oiê, Ana! … no dia *02/12 (quarta-feira)*, às *16h15*. …",
  data: "02/12 (quarta-feira)",
  hora: "16h15",
};

function respostaDoModelo(json: unknown, stop_reason = "end_turn") {
  return { stop_reason, content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(json) }] };
}

beforeEach(() => {
  sdk.create.mockReset();
  sdk.opcoes.length = 0;
});

describe("lerSaidaClassificacao", () => {
  it("aceita só os valores do schema", () => {
    expect(lerSaidaClassificacao('{"intencao":"SIM","confianca":"alta"}')).toEqual({ intencao: "SIM", confianca: "alta" });
    expect(lerSaidaClassificacao('{"intencao":"TALVEZ","confianca":"alta"}')).toBeNull();
    expect(lerSaidaClassificacao('{"intencao":"SIM","confianca":"media"}')).toBeNull();
    expect(lerSaidaClassificacao("não é json")).toBeNull();
    expect(lerSaidaClassificacao(null)).toBeNull();
  });
});

describe("classificarRespostaConfirmacao (IA mockada)", () => {
  it("chama o Haiku 5.5 com effort low e saída JSON forçada, com modelo e mensagens no conteúdo", async () => {
    sdk.create.mockResolvedValue(respostaDoModelo({ intencao: "SIM", confianca: "alta" }));
    const r = await classificarRespostaConfirmacao({ ...entrada, mensagens: ["Olá bom dia", "Pode ser sim dia 2 às 16:15"] });
    expect(r).toEqual({ intencao: "SIM", confianca: "alta" });
    const params = sdk.create.mock.calls[0][0];
    expect(params.model).toBe(MODELO_CLASSIFICADOR_CONFIRMACAO);
    expect(MODELO_CLASSIFICADOR_CONFIRMACAO).toBe("claude-haiku-5-5");
    expect(params.output_config.effort).toBe("low");
    expect(params.output_config.format.type).toBe("json_schema");
    expect(params.output_config.format.schema.properties.intencao.enum).toEqual(["SIM", "NAO", "OUTRO"]);
    expect(params.system).toContain("confirmação");
    expect(params.messages[0].content).toBe(
      montarEntradaClassificador({ ...entrada, mensagens: ["Olá bom dia", "Pode ser sim dia 2 às 16:15"] })
    );
    expect(params.messages[0].content).toContain("Sessão: dia 02/12 (quarta-feira), às 16h15.");
    expect(sdk.opcoes[0]).toEqual({ timeout: 20_000, maxRetries: 1 });
  });

  it.each([
    ["Pode ser sim dia 2 às 16:15", "SIM"],
    ["confirmadíssimo, obrigada!", "SIM"],
    ["não vou conseguir, posso trocar pra quinta?", "NAO"],
    ["qual o endereço mesmo?", "OUTRO"],
    ["sim, mas pode ser às 17h?", "OUTRO"],
  ] as const)("'%s' → %s (repassa a saída do modelo)", async (mensagem, intencao) => {
    sdk.create.mockResolvedValue(respostaDoModelo({ intencao, confianca: "alta" }));
    expect(await classificarRespostaConfirmacao({ ...entrada, mensagens: [mensagem] })).toEqual({ intencao, confianca: "alta" });
  });

  it("falha da API → null (nunca lança)", async () => {
    sdk.create.mockRejectedValue(new Error("529 overloaded"));
    expect(await classificarRespostaConfirmacao({ ...entrada, mensagens: ["sim sim"] })).toBeNull();
  });

  it("resposta cortada ou recusada → null", async () => {
    sdk.create.mockResolvedValue(respostaDoModelo({ intencao: "SIM", confianca: "alta" }, "max_tokens"));
    expect(await classificarRespostaConfirmacao({ ...entrada, mensagens: ["sim"] })).toBeNull();
    sdk.create.mockResolvedValue({ stop_reason: "refusal", content: [] });
    expect(await classificarRespostaConfirmacao({ ...entrada, mensagens: ["sim"] })).toBeNull();
  });

  it("sem texto → null, sem chamar a API", async () => {
    expect(await classificarRespostaConfirmacao({ ...entrada, mensagens: ["  ", ""] })).toBeNull();
    expect(sdk.create).not.toHaveBeenCalled();
  });
});
