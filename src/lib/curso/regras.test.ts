import { describe, expect, it } from "vitest";
import {
  LINK_AREA_MEMBROS_PADRAO,
  PRECO_CENTAVOS_PADRAO,
  aulaDevida,
  cabecalhosCors,
  configCurso,
  cursoAtivo,
  diasDesdeSP,
  extrairUrlCheckout,
  parametrosAula,
  primeiroNome,
  proximaAulaParaAvisar,
  validarDadosCompra,
  origemDaVenda,
  precoPadrao,
} from "./regras";

// Pagamento às 23h30 de 21/12 em São Paulo (02:30 UTC de 22/12).
const pagoEm = new Date("2026-12-22T02:30:00Z");
const diaSP = (dia: string, hora = "12:00") => new Date(`${dia}T${hora}:00-03:00`);

describe("validarDadosCompra", () => {
  it("aceita dados válidos e normaliza o telefone para E.164 sem +", () => {
    const r = validarDadosCompra({ nome: "  Maria   da Silva ", email: "Maria@Email.com ", whatsapp: "(11) 98765-4321" });
    expect(r).toEqual({ ok: true, dados: { nome: "Maria da Silva", email: "maria@email.com", telefone: "5511987654321", origem: "" } });
  });

  it("guarda a origem pela UTM do formulário", () => {
    const r = validarDadosCompra({ nome: "Maria", email: "m@x.com", whatsapp: "11987654321", utm_source: "meta", utm_medium: "pago", utm_content: "GanchoA" });
    expect(r.ok && r.dados.origem).toBe("Tráfego (GanchoA)");
  });

  it("recusa e-mail, nome ou telefone inválidos", () => {
    expect(validarDadosCompra({ nome: "Maria", email: "maria", whatsapp: "11987654321" }).ok).toBe(false);
    expect(validarDadosCompra({ nome: "M", email: "m@x.com", whatsapp: "11987654321" }).ok).toBe(false);
    expect(validarDadosCompra({ nome: "Maria", email: "m@x.com", whatsapp: "123" }).ok).toBe(false);
    expect(validarDadosCompra(null).ok).toBe(false);
  });
});

describe("precoPadrao", () => {
  it("R$ 397 até 31/01/2027 23:59 em SP, R$ 797 a partir de 01/02", () => {
    expect(precoPadrao(new Date("2027-01-01T03:00:00Z"))).toBe(39700);
    expect(precoPadrao(new Date("2027-02-01T02:59:59Z"))).toBe(39700);
    expect(precoPadrao(new Date("2027-02-01T03:00:00Z"))).toBe(79700);
    expect(configCurso({}, new Date("2027-02-15T12:00:00Z")).precoCentavos).toBe(79700);
    expect(configCurso({ CURSO_PRECO_CENTAVOS: "29700" }, new Date("2027-02-15T12:00:00Z")).precoCentavos).toBe(29700);
  });
});

describe("origemDaVenda", () => {
  it("mesma regra da planilha da Appmax", () => {
    expect(origemDaVenda({})).toBe("");
    expect(origemDaVenda({ utm_source: "organico" })).toBe("Orgânico");
    expect(origemDaVenda({ utm_source: "ig", utm_medium: "social", utm_content: "link_in_bio" })).toBe("Orgânico (link da bio)");
    expect(origemDaVenda({ utm_source: "meta", utm_medium: "pago", utm_content: "UltimaChamada" })).toBe("Tráfego (UltimaChamada)");
    expect(origemDaVenda({ utm_source: "meta", utm_campaign: "Janeiro" })).toBe("Tráfego (Janeiro)");
  });
});

describe("primeiroNome", () => {
  it("pega o primeiro nome com inicial maiúscula", () => {
    expect(primeiroNome("maria DA silva")).toBe("Maria");
    expect(primeiroNome("   ")).toBe("tudo bem");
  });
});

describe("extrairUrlCheckout", () => {
  it("acha a URL nos nomes prováveis, inclusive dentro de data", () => {
    expect(extrairUrlCheckout({ url: "https://checkout.infinitepay.io/x" })).toBe("https://checkout.infinitepay.io/x");
    expect(extrairUrlCheckout({ link: "https://pay.example/y" })).toBe("https://pay.example/y");
    expect(extrairUrlCheckout({ data: { checkout_url: "https://pay.example/z" } })).toBe("https://pay.example/z");
  });

  it("ignora o que não é URL https", () => {
    expect(extrairUrlCheckout({ url: "http://inseguro" })).toBeNull();
    expect(extrairUrlCheckout("texto")).toBeNull();
    expect(extrairUrlCheckout(null)).toBeNull();
  });
});

describe("dias e aulas pelo calendário de São Paulo", () => {
  it("conta dias de calendário em SP, não 24h corridas", () => {
    expect(diasDesdeSP(pagoEm, diaSP("2026-12-21", "23:59"))).toBe(0);
    expect(diasDesdeSP(pagoEm, diaSP("2026-12-22", "09:00"))).toBe(1);
  });

  it("aula 1 no dia da compra, aula 2 no 7º dia, nunca passa de 12", () => {
    expect(aulaDevida(pagoEm, diaSP("2026-12-21", "23:45"))).toBe(1);
    expect(aulaDevida(pagoEm, diaSP("2026-12-27", "09:00"))).toBe(1);
    expect(aulaDevida(pagoEm, diaSP("2026-12-28", "09:00"))).toBe(2);
    expect(aulaDevida(pagoEm, diaSP("2027-01-04", "09:00"))).toBe(3);
    expect(aulaDevida(pagoEm, diaSP("2027-03-08", "09:00"))).toBe(12);
    expect(aulaDevida(pagoEm, diaSP("2028-01-01", "09:00"))).toBe(12);
  });
});

describe("proximaAulaParaAvisar", () => {
  const base = { pagoEm, ultimaAulaAvisada: 1, status: "PAGO" };

  it("avisa a aula 2 no 7º dia e nada antes", () => {
    expect(proximaAulaParaAvisar(base, diaSP("2026-12-27"))).toBeNull();
    expect(proximaAulaParaAvisar(base, diaSP("2026-12-28"))).toBe(2);
  });

  it("com o cron parado, manda uma aula atrasada por vez", () => {
    expect(proximaAulaParaAvisar(base, diaSP("2027-01-20"))).toBe(2);
    expect(proximaAulaParaAvisar({ ...base, ultimaAulaAvisada: 2 }, diaSP("2027-01-20"))).toBe(3);
  });

  it("não avisa quem não pagou, quem não recebeu a boas-vindas ou quem já chegou na 12", () => {
    expect(proximaAulaParaAvisar({ ...base, status: "AGUARDANDO" }, diaSP("2027-01-20"))).toBeNull();
    expect(proximaAulaParaAvisar({ ...base, pagoEm: null }, diaSP("2027-01-20"))).toBeNull();
    expect(proximaAulaParaAvisar({ ...base, ultimaAulaAvisada: 0 }, diaSP("2027-01-20"))).toBeNull();
    expect(proximaAulaParaAvisar({ ...base, ultimaAulaAvisada: 12 }, diaSP("2028-01-01"))).toBeNull();
  });
});

describe("parâmetros e configuração", () => {
  it("modelo da aula: primeiro nome, número, link", () => {
    expect(parametrosAula("ana paula", 3, "https://x")).toEqual(["Ana", "3", "https://x"]);
  });

  it("valores padrão e trava", () => {
    const c = configCurso({}, new Date("2027-01-10T12:00:00Z"));
    expect(c.handle).toBe("prservicosdigitais");
    expect(c.precoCentavos).toBe(PRECO_CENTAVOS_PADRAO);
    expect(c.linkAreaMembros).toBe(LINK_AREA_MEMBROS_PADRAO);
    expect(c.precoCentavos).toBe(39700);
    expect(c.urlObrigado).toBe("https://pamelarachid.com.br/obrigado-voz-exponencial/");
    expect(configCurso({ CURSO_PRECO_CENTAVOS: "abc" }).precoCentavos).toBe(PRECO_CENTAVOS_PADRAO);
    expect(configCurso({ CURSO_PRECO_CENTAVOS: "29700" }).precoCentavos).toBe(29700);
    expect(cursoAtivo({})).toBe(true);
    expect(cursoAtivo({ CURSO_VOZ_EXP_ATIVO: "false" })).toBe(false);
  });

  it("CORS só para o site", () => {
    const permitidas = configCurso({}).origensPermitidas;
    expect(cabecalhosCors("https://pamelarachid.com.br", permitidas)["Access-Control-Allow-Origin"]).toBe(
      "https://pamelarachid.com.br"
    );
    expect(cabecalhosCors("https://outro.site", permitidas)).toEqual({});
    expect(cabecalhosCors(null, permitidas)).toEqual({});
  });
});
