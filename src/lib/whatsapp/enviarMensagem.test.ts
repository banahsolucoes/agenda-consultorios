import { afterEach, describe, expect, it, vi } from "vitest";
import { componenteBotaoUrl, enviarTemplateCorpoBotaoUrl } from "./enviarMensagem";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("botão de URL dinâmica", () => {
  it("monta o componente do botão", () => {
    expect(componenteBotaoUrl(0, "abc-defg-hij")).toEqual({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: "abc-defg-hij" }],
    });
  });

  it("enviarTemplateCorpoBotaoUrl manda corpo + botão no payload da Meta", async () => {
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "pn1");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "tok");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ messages: [{ id: "wamid.x" }], contacts: [{ wa_id: "5511993944786" }] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const resultado = await enviarTemplateCorpoBotaoUrl(
      "11993944786",
      "lembrete_sessao_online_link",
      ["Ana", "14:30"],
      "abc-defg-hij"
    );

    expect(resultado).toMatchObject({ sucesso: true, wamid: "wamid.x" });
    const corpo = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(corpo).toMatchObject({
      messaging_product: "whatsapp",
      to: "5511993944786",
      type: "template",
      template: {
        name: "lembrete_sessao_online_link",
        language: { code: "pt_BR" },
        components: [
          { type: "body", parameters: [{ type: "text", text: "Ana" }, { type: "text", text: "14:30" }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "abc-defg-hij" }] },
        ],
      },
    });
  });
});
