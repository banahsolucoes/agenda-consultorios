import { describe, expect, it } from "vitest";
import { estadoTelefone } from "./CampoTelefone";

describe("CampoTelefone — país detectado e bloqueio", () => {
  it("mostra o país do número válido", () => {
    expect(estadoTelefone("+1 407 308-1482")).toEqual({ pais: "US", invalido: false });
    expect(estadoTelefone("(11) 99999-9999")).toEqual({ pais: "BR", invalido: false });
  });

  it("vazio não é erro; número inválido é", () => {
    expect(estadoTelefone("")).toEqual({ pais: null, invalido: false });
    expect(estadoTelefone("123")).toEqual({ pais: null, invalido: true });
    expect(estadoTelefone("(47) 9912-4403")).toEqual({ pais: null, invalido: true });
  });
});
