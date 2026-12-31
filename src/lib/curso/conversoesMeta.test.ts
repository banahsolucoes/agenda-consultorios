import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { corpoEventoCompra, enviarCompraParaMeta } from "./conversoesMeta";
import { opcoesDoLink } from "./infinitepay";

const h = (t: string) => createHash("sha256").update(t).digest("hex");
const compra = { pedido: "VE-abc", email: " Maria@X.com ", telefone: "5511987654321", nome: "Maria da Silva", valorCentavos: 39700, pagoEm: new Date("2027-01-01T13:00:00Z") };

describe("Purchase pelo servidor", () => {
  it("mesmo event_id da página, valor do curso e dados com hash", () => {
    const e = (corpoEventoCompra(compra).data as { user_data: Record<string, unknown> }[])[0];
    expect(e).toMatchObject({ event_name: "Purchase", event_id: "VE-abc", action_source: "website", custom_data: { value: 397, currency: "BRL" } });
    expect(e.user_data.em).toEqual([h("maria@x.com")]);
    expect(e.user_data.ph).toEqual([h("5511987654321")]);
    expect(e.user_data.fn).toEqual([h("maria")]);
    expect(e.user_data.ln).toEqual([h("silva")]);
  });

  it("sem token ou pixel não chama a Meta", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    await enviarCompraParaMeta(compra, {});
    await enviarCompraParaMeta(compra, { CURSO_META_CAPI_TOKEN: "x" });
    expect(f).not.toHaveBeenCalled();
    f.mockRestore();
  });
});

describe("opções do link da InfinitePay", () => {
  it("sem endereço, um pagamento, juros para o cliente, 3 dias", () => {
    const o = opcoesDoLink(new Date("2027-01-01T00:00:00Z"));
    expect(o).toEqual({ require_delivery_address: false, single_payment: true, assured_installments: 0, valid_until: "2027-01-04T00:00:00.000Z" });
  });
});
