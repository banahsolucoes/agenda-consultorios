import { describe, expect, it } from "vitest";
import { dadosZerarConversa, desdeZerado, inicioJanelaHumano, podeZerarConversaTeste } from "./zerarTeste";

const env = { WHATSAPP_LEAD_TESTE_NUMEROS: "5511950329645,5511993944786" };

describe("podeZerarConversaTeste", () => {
  it("ADMIN + número de teste → pode", () => {
    expect(podeZerarConversaTeste({ papel: "ADMIN", telefone: "5511950329645", env })).toBe(true);
  });
  it("número que não é de teste → nunca, nem para ADMIN", () => {
    expect(podeZerarConversaTeste({ papel: "ADMIN", telefone: "5511988887777", env })).toBe(false);
    expect(podeZerarConversaTeste({ papel: "ADMIN", telefone: "5511950329645", env: {} })).toBe(false);
  });
  it("só ADMIN", () => {
    expect(podeZerarConversaTeste({ papel: "PROFISSIONAL", telefone: "5511950329645", env })).toBe(false);
    expect(podeZerarConversaTeste({ papel: "OPERADOR", telefone: "5511950329645", env })).toBe(false);
  });
});

describe("efeito do reset", () => {
  const zeradoEm = new Date("2026-12-10T22:00:00Z");
  it("volta para aberta e marca zeradoEm", () => {
    expect(dadosZerarConversa(zeradoEm)).toEqual({ estado: "aberta", zeradoEm });
  });
  it("mensagens anteriores ao reset deixam de contar (sem reset, todas contam)", () => {
    const msgs = [{ criadoEm: new Date("2026-12-10T12:18:00Z") }, { criadoEm: new Date("2026-12-10T22:05:00Z") }];
    expect(desdeZerado(msgs, zeradoEm)).toEqual([msgs[1]]);
    expect(desdeZerado(msgs, null)).toEqual(msgs);
  });
  it("janela da regra das 24h começa no reset quando ele é mais recente", () => {
    const agora = new Date("2026-12-10T22:30:00Z");
    const dia = 24 * 3600_000;
    expect(inicioJanelaHumano(agora, dia, zeradoEm)).toEqual(zeradoEm);
    expect(inicioJanelaHumano(agora, dia, null)).toEqual(new Date(agora.getTime() - dia));
    expect(inicioJanelaHumano(agora, dia, new Date("2026-12-01T00:00:00Z"))).toEqual(new Date(agora.getTime() - dia));
  });
});
