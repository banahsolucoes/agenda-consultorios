import { describe, expect, it } from "vitest";
import { classificarEntradaWebhook, textoDaMensagem } from "./edicaoMensagem";

describe("edição de mensagem no webhook (§10.33)", () => {
  it("type edit: wamid da original e texto novo", () => {
    expect(
      classificarEntradaWebhook({
        id: "wamid.EDIT",
        type: "edit",
        edit: { original_message_id: "wamid.ORIG", message: { type: "text", text: { body: " Texto novo " } } },
      })
    ).toEqual({ tipo: "edicao", wamidOriginal: "wamid.ORIG", textoNovo: "Texto novo" });
  });

  it("edição de legenda de mídia (exemplo da Meta)", () => {
    expect(
      classificarEntradaWebhook({
        type: "edit",
        edit: { original_message_id: "wamid.ORIG", message: { context: { id: "M0" }, type: "image", image: { caption: "Nova legenda" } } },
      })
    ).toEqual({ tipo: "edicao", wamidOriginal: "wamid.ORIG", textoNovo: "Nova legenda" });
  });

  it("edição sem conteúdo (unsupported/edit) e mensagem comum", () => {
    expect(classificarEntradaWebhook({ type: "unsupported", unsupported: { type: "edit" } })).toEqual({ tipo: "edicao_sem_conteudo" });
    expect(classificarEntradaWebhook({ type: "unsupported", unsupported: { type: "poll" } })).toEqual({ tipo: "mensagem" });
    expect(classificarEntradaWebhook({ type: "text", text: { body: "oi" } })).toEqual({ tipo: "mensagem" });
  });

  it("textoDaMensagem: texto, botão e interativo, como antes", () => {
    expect(textoDaMensagem({ type: "text", text: { body: "oi" } })).toBe("oi");
    expect(textoDaMensagem({ type: "button", button: { text: "SIM" } })).toBe("SIM");
    expect(textoDaMensagem({ type: "interactive", interactive: { button_reply: { title: "TIRAR DÚVIDAS" } } })).toBe("TIRAR DÚVIDAS");
    expect(textoDaMensagem({ type: "audio" })).toBe("");
  });
});
