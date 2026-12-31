import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), batchGet: vi.fn(), escopo: vi.fn() }));
vi.mock("@/lib/whatsapp/leadsPlanilhaSheets", async (original) => ({
  ...(await original<typeof import("@/lib/whatsapp/leadsPlanilhaSheets")>()),
  clienteSheets: (_cred: unknown, escopo: string) => {
    api.escopo(escopo);
    return { spreadsheets: { get: api.get, values: { batchGet: api.batchGet } } };
  },
}));

import { acharColunasVendas, lerVendas, procurarAluno, temValor, vendaDesfeita, vendaPaga } from "./alunosCurso";
import { CACHE_VENDAS_MS, TIMEOUT_VENDAS_MS, consultarAlunoDoCurso, limparCacheVendasCurso } from "./alunosCursoSheets";

const FONE = "5511987654321"; // fictício
const CAB = ["Data", "Pedido", "Nome", "E-mail", "Telefone", "Status"];

describe("colunas pelo cabeçalho", () => {
  it("em qualquer ordem, com acento, maiúsculas e nomes parecidos", () => {
    expect(acharColunasVendas(CAB)).toEqual({ telefones: [4], nome: 2, pedido: 1, status: [5], estornado: [], data: 0 });
    expect(acharColunasVendas(["STATUS DO PAGAMENTO", "Celular", "Nº do Pedido", "Nome do Cliente", "Data da compra"])).toEqual({
      telefones: [1], nome: 3, pedido: 2, status: [0], estornado: [], data: 4,
    });
  });
  it("colunas de controle de envio não são telefone nem status da venda", () => {
    const c = acharColunasVendas(["WhatsApp enviado", "Status WhatsApp", "Telefone", "Status do pedido", "Data do pedido", "Pedido"]);
    expect(c).toMatchObject({ telefones: [2], status: [3], data: 4, pedido: 5 });
  });
  it("sem coluna de telefone: null", () => {
    expect(acharColunasVendas(["Nome", "Pedido", "WhatsApp enviado"])).toBeNull();
    expect(lerVendas([["Nome", "Pedido"], ["Ana", 1]])).toBeNull();
  });
});

describe("procurarAluno", () => {
  const achar = (...linhas: unknown[][]) => procurarAluno(lerVendas([CAB, ...linhas])!, FONE);
  const linha = (tel: unknown, status = "Pago", pedido: unknown = 10, data: unknown = 46380) => [data, pedido, "Ana Souza", "a@x", tel, status];

  it("casa formatos diferentes e tolera o 9º dígito dos dois lados", () => {
    for (const tel of ["(11) 98765-4321", 11987654321, 5511987654321, "+55 11 98765-4321", "11 8765-4321", "551187654321"]) {
      expect(achar(linha(tel)), String(tel)).toEqual({ situacao: "sim", nome: "Ana Souza", pedido: "10" });
    }
    expect(procurarAluno(lerVendas([CAB, linha("(11) 98765-4321")])!, "551187654321").situacao).toBe("sim");
  });
  it("outro telefone ou vazio: não", () => {
    expect(achar(linha("(11) 91234-5678"), linha(""))).toEqual({ situacao: "nao" });
  });
  it("reembolsado, cancelado e estornado não contam; pedido de reembolso ainda conta", () => {
    for (const s of ["Reembolsado", "CANCELADA", "estornado", "refunded"]) {
      expect(vendaDesfeita(s)).toBe(true);
      expect(achar(linha(FONE, s)), s).toEqual({ situacao: "nao" });
    }
    expect(achar(linha(FONE, "Reembolso solicitado")).situacao).toBe("sim");
  });
  it("mesmo pedido pago e depois reembolsado em outra linha: não; outra compra válida: sim, a mais recente", () => {
    expect(achar(linha(FONE, "Pago", 10), linha(FONE, "Reembolsado", 10)).situacao).toBe("nao");
    expect(
      achar(linha(FONE, "Pago", 12, "30/12/2026"), linha(FONE, "Pago", 11, "01/12/2026"), linha(FONE, "Cancelado", 10))
    ).toMatchObject({ situacao: "sim", pedido: "12" });
  });
});

describe("planilha real: cabeçalho da aba Vendas (dados inventados)", () => {
  const REAL = [
    "Data", "Pedido", "Cliente", "Telefone", "E-mail", "Produto", "Pagamento", "Parcelas",
    "Total", "Valor líquido", "Estornado", "Status", "WhatsApp", "Origem",
  ];
  const venda = (v: { pedido?: string; status?: unknown; estornado?: unknown; tel?: unknown; whats?: string; data?: string } = {}) => [
    v.data ?? "30/12/2026 10:10", v.pedido ?? "A1", "Bia Teste", v.tel ?? "(11) 98765-4321", "bia@exemplo.com", "Voz Exponencial",
    "Cartão", 12, "R$ 197,00", "R$ 180,00", v.estornado ?? "R$ 0,00", v.status ?? "Paga", v.whats ?? "Enviado 30/12 10:14", "Instagram",
  ];
  const achar = (...linhas: unknown[][]) => procurarAluno(lerVendas([REAL, ...linhas])!, FONE).situacao;

  it("acha cada coluna; WhatsApp não é telefone e Estornado não é status", () => {
    expect(acharColunasVendas(REAL)).toEqual({ telefones: [3], nome: 2, pedido: 1, status: [11], estornado: [10], data: 0 });
  });

  it("WhatsApp só é telefone quando não há outra coluna", () => {
    for (const tel of ["Telefone", "Celular", "Fone"]) expect(acharColunasVendas(["WhatsApp", tel])!.telefones).toEqual([1]);
    expect(acharColunasVendas(["Nome", "WhatsApp"])!.telefones).toEqual([1]);
    expect(achar(venda({ tel: "", whats: FONE }))).toBe("nao");
    expect(achar(venda({ whats: "Erro: telefone inválido" }))).toBe("sim");
  });

  it("só a venda paga conta", () => {
    for (const s of ["Paga", "pago", "APROVADA", "Aprovado", "paid", "Approved", "Reembolso solicitado"]) {
      expect(vendaPaga(s), s).toBe(true);
      expect(achar(venda({ status: s })), s).toBe("sim");
    }
    for (const s of [
      "Abandonou o checkout", "Cartão recusado", "Pendente", "", "Não paga", "nao pago", "Não aprovada", "Unpaid", "not paid",
      "Aguardando ser paga", "Reembolsada", "Cancelada", "Estornada",
    ]) {
      expect(achar(venda({ status: s })), s).toBe("nao");
    }
  });

  it("valor em Estornado maior que zero: não conta, mesmo com status Paga", () => {
    for (const v of ["R$ 197,00", "R$ 1.197,00", "R$ 0,50", 197, 0.5]) {
      expect(temValor(v), String(v)).toBe(true);
      expect(achar(venda({ estornado: v })), String(v)).toBe("nao");
    }
    for (const v of ["R$ 0,00", "0", 0, "", "-", null]) expect(temValor(v), String(v)).toBe(false);
    expect(achar(venda({ estornado: 0 }))).toBe("sim");
  });

  it("dois cartões recusados e depois uma paga, com pedidos diferentes: é aluna, com o pedido pago", () => {
    const linhas = [
      venda({ pedido: "A1", status: "Cartão recusado", data: "30/12/2026 10:01" }),
      venda({ pedido: "A2", status: "Cartão recusado", data: "30/12/2026 10:05" }),
      venda({ pedido: "A3", status: "Paga", data: "30/12/2026 10:10" }),
    ];
    for (const ordem of [linhas, [...linhas].reverse()]) {
      expect(procurarAluno(lerVendas([REAL, ...ordem])!, FONE)).toEqual({ situacao: "sim", nome: "Bia Teste", pedido: "A3" });
    }
    expect(achar(linhas[0], linhas[1])).toBe("nao");
  });
});

describe("consultarAlunoDoCurso", () => {
  const env = {
    PLANILHA_VENDAS_CURSO_ID: "plan1",
    GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "x@y", private_key: "k" }),
  };
  const erros = vi.spyOn(console, "error").mockImplementation(() => {});

  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    limparCacheVendasCurso();
    api.get.mockResolvedValue({ data: { sheets: [{ properties: { title: "Resumo" } }, { properties: { title: "Vendas" } }] } });
    api.batchGet.mockResolvedValue({
      data: { valueRanges: [{ values: [["Total", 1]] }, { values: [CAB, [46380, 10, "Ana", "a@x", FONE, "Pago"]] }] },
    });
  });

  it("acha a aba certa, só leitura, e usa o cache por 5 min", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    expect(await consultarAlunoDoCurso(FONE, env)).toEqual({ situacao: "sim", nome: "Ana", pedido: "10" });
    expect(await consultarAlunoDoCurso("5511900000000", env)).toEqual({ situacao: "nao" });
    expect(api.batchGet).toHaveBeenCalledTimes(1);
    expect(api.escopo).toHaveBeenCalledWith("https://www.googleapis.com/auth/spreadsheets.readonly");
    vi.setSystemTime(Date.now() + CACHE_VENDAS_MS + 1);
    await consultarAlunoDoCurso(FONE, env);
    expect(api.batchGet).toHaveBeenCalledTimes(2);
  });

  it("a aba Vendas tem prioridade sobre outra aba com telefone", async () => {
    api.get.mockResolvedValue({ data: { sheets: [{ properties: { title: "Contatos" } }, { properties: { title: "Vendas" } }] } });
    await consultarAlunoDoCurso(FONE, env);
    expect(api.batchGet.mock.calls[0][0].ranges).toEqual(["'Vendas'", "'Contatos'"]);
  });

  it("i) variável ausente, credencial inválida, erro ou sem coluna de telefone: não sei, sem dados pessoais no log", async () => {
    expect(await consultarAlunoDoCurso(FONE, {})).toEqual({ situacao: "nao_sei" });
    expect(await consultarAlunoDoCurso(FONE, { ...env, GOOGLE_SERVICE_ACCOUNT_JSON: "" })).toEqual({ situacao: "nao_sei" });
    api.get.mockRejectedValueOnce(Object.assign(new Error("Forbidden"), { code: 403 }));
    expect(await consultarAlunoDoCurso(FONE, env)).toEqual({ situacao: "nao_sei" });
    api.batchGet.mockResolvedValueOnce({ data: { valueRanges: [{ values: [["Nome"], ["Ana"]] }] } });
    expect(await consultarAlunoDoCurso(FONE, env)).toEqual({ situacao: "nao_sei" });
    expect(erros).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(erros.mock.calls)).not.toMatch(/Ana|987654321/);
  });

  it("i) planilha que não responde: não sei depois do timeout", async () => {
    vi.useFakeTimers();
    api.get.mockReturnValue(new Promise(() => {}));
    const r = consultarAlunoDoCurso(FONE, env);
    await vi.advanceTimersByTimeAsync(TIMEOUT_VENDAS_MS);
    expect(await r).toEqual({ situacao: "nao_sei" });
  });
});
