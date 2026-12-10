import { describe, expect, it } from "vitest";
import {
  ERRO_TELEFONE_INVALIDO,
  analisarTelefone,
  bandeiraPais,
  formatarTelefoneExibicao,
  normalizarTelefoneE164,
  telefoneMetaE164,
  telefoneParaGravar,
  telefoneParaImportar,
  validarTelefoneCadastro,
} from "./telefone";

describe("normalizarTelefoneE164 — número estrangeiro (caso Roseane, +1 407 308-1482)", () => {
  it("com + mantém o país e NÃO prefixa 55", () => {
    expect(normalizarTelefoneE164("+1 (407) 308-1482")).toBe("14073081482");
    expect(normalizarTelefoneE164("+13219489335")).toBe("13219489335");
    expect(normalizarTelefoneE164("+41 76 581 43 10")).toBe("41765814310"); // Suíça
    expect(normalizarTelefoneE164("+393394800698")).toBe("393394800698"); // Itália
    expect(normalizarTelefoneE164("00 1 407 308 1482")).toBe("14073081482");
  });

  it("sem +, mas com código de país válido e sem formato brasileiro: mantém o país", () => {
    expect(normalizarTelefoneE164("14073081482")).toBe("14073081482");
    expect(normalizarTelefoneE164("1 407 308 1482")).toBe("14073081482");
    expect(normalizarTelefoneE164("15864431868")).toBe("15864431868");
    expect(normalizarTelefoneE164("447565621833")).toBe("447565621833");
  });
});

describe("normalizarTelefoneE164 — Brasil (sem mudança de comportamento)", () => {
  it("10-11 dígitos sem código → 55", () => {
    expect(normalizarTelefoneE164("(11) 99999-9999")).toBe("5511999999999");
    expect(normalizarTelefoneE164("11999999999")).toBe("5511999999999");
    expect(normalizarTelefoneE164("(11) 3333-4444")).toBe("551133334444");
    expect(normalizarTelefoneE164("011 98888-7777")).toBe("5511988887777");
  });

  it("celular antigo sem o nono dígito continua Brasil (não vira Noruega +47 nem Suíça +41)", () => {
    expect(normalizarTelefoneE164("(47) 9912-4403")).toBe("554799124403");
    expect(normalizarTelefoneE164("41 9936-2147")).toBe("554199362147");
    expect(analisarTelefone("(47) 9912-4403")).toMatchObject({ pais: "BR", valido: false });
  });

  it("já com 55 (formato da Meta), inclusive sem o nono dígito", () => {
    expect(normalizarTelefoneE164("5511950329645")).toBe("5511950329645");
    expect(normalizarTelefoneE164("551150329645")).toBe("551150329645");
    expect(normalizarTelefoneE164("+55 (71) 9904-7009")).toBe("557199047009");
  });

  it("lixo → null", () => {
    for (const v of ["", "   ", "123", "abc", "+1 23"]) expect(normalizarTelefoneE164(v)).toBeNull();
  });
});

describe("analisarTelefone — país detectado", () => {
  it("devolve país e validade", () => {
    expect(analisarTelefone("+1 (407) 308-1482")).toEqual({ e164: "14073081482", pais: "US", valido: true });
    expect(analisarTelefone("(11) 99999-9999")).toEqual({ e164: "5511999999999", pais: "BR", valido: true });
    expect(analisarTelefone("+351 912 345 678")).toEqual({ e164: "351912345678", pais: "PT", valido: true });
  });
});

describe("telefone da Meta (webhook) casa com o cadastro", () => {
  it("from 14073081482 = cadastro +1 (407) 308-1482", () => {
    expect(telefoneMetaE164("14073081482")).toBe(normalizarTelefoneE164("+1 (407) 308-1482"));
    expect(telefoneMetaE164("14073081482")).toBe(normalizarTelefoneE164("14073081482"));
  });

  it("from brasileiro, com e sem o nono dígito, casa como antes", () => {
    expect(telefoneMetaE164("5511950329645")).toBe(normalizarTelefoneE164("(11) 95032-9645"));
    expect(telefoneMetaE164("554799124403")).toBe(normalizarTelefoneE164("(47) 9912-4403"));
  });
});

describe("cadastro: validarTelefoneCadastro / telefoneParaGravar", () => {
  it("aceita +1 407 308-1482 e grava em E.164 sem +", () => {
    expect(validarTelefoneCadastro("+1 407 308-1482")).toEqual({ ok: true, e164: "14073081482", pais: "US" });
    expect(telefoneParaGravar("+1 407 308-1482")).toEqual({ ok: true, valor: "14073081482" });
    expect(telefoneParaGravar("(11) 99999-9999")).toEqual({ ok: true, valor: "5511999999999" });
  });

  it("vazio é permitido (telefone opcional)", () => {
    expect(telefoneParaGravar("")).toEqual({ ok: true, valor: null });
    expect(telefoneParaGravar(undefined)).toEqual({ ok: true, valor: null });
  });

  it("bloqueia número inválido com mensagem clara", () => {
    expect(telefoneParaGravar("123")).toEqual({ ok: false, erro: ERRO_TELEFONE_INVALIDO });
    expect(telefoneParaGravar("(47) 9912-4403")).toEqual({ ok: false, erro: ERRO_TELEFONE_INVALIDO });
    expect(ERRO_TELEFONE_INVALIDO).toContain("+1 407 308-1482");
  });

  it("edição sem mexer no telefone antigo fora do padrão não trava o salvamento", () => {
    expect(telefoneParaGravar("(47) 9912-4403", "(47) 9912-4403")).toEqual({ ok: true, valor: "(47) 9912-4403" });
  });

  it("telefone antigo válido reenviado pelo formulário (já formatado) vira E.164", () => {
    const atual = "+1 (407) 308-1482";
    expect(telefoneParaGravar(formatarTelefoneExibicao(atual), atual)).toEqual({ ok: true, valor: "14073081482" });
  });

  it("importação: válido vira E.164; fora do padrão fica como veio", () => {
    expect(telefoneParaImportar("+1 (407) 308-1482")).toBe("14073081482");
    expect(telefoneParaImportar(" (47) 9912-4403 ")).toBe("(47) 9912-4403");
    expect(telefoneParaImportar("")).toBeNull();
  });
});

describe("exibição", () => {
  it("Brasil no formato nacional; outros países no internacional; fora do padrão como está", () => {
    expect(formatarTelefoneExibicao("5511999999999")).toBe("(11) 99999-9999");
    expect(formatarTelefoneExibicao("14073081482")).toBe("+1 407 308 1482");
    expect(formatarTelefoneExibicao("(47) 9912-4403")).toBe("(47) 9912-4403");
    expect(formatarTelefoneExibicao(null)).toBe("");
  });

  it("bandeira do país", () => {
    expect(bandeiraPais("US")).toBe("🇺🇸");
    expect(bandeiraPais("BR")).toBe("🇧🇷");
    expect(bandeiraPais(null)).toBe("");
  });
});
