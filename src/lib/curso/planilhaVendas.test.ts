import { describe, expect, it } from "vitest";
import {
  acharCabecalho,
  acharLinhaDoPedido,
  dataPlanilha,
  letraColuna,
  protegerTexto,
  telefonePlanilha,
  textoEnviado,
  valoresDaVenda,
  type AlunoPlanilha,
} from "./planilhaVendas";

// Cabeçalho real da aba "Vendas" (§10.36).
const CABECALHO = ["Data", "Pedido", "Cliente", "Telefone", "E-mail", "Produto", "Pagamento", "Parcelas", "Total", "Valor líquido", "Estornado", "Status", "WhatsApp", "Origem"];

const aluno: AlunoPlanilha = {
  pedido: "VE-abc123",
  nome: "Maria Silva",
  email: "maria@x.com",
  telefone: "5511987654321",
  criadoEm: new Date("2027-01-01T13:05:00Z"),
  valorCentavos: 39700,
  origem: "Tráfego (GanchoA)",
  status: "AGUARDANDO",
  formaPagamento: null,
  parcelas: null,
  valorPagoCentavos: null,
};

describe("planilha de vendas", () => {
  it("acha as colunas pelo título", () => {
    const cab = acharCabecalho([CABECALHO])!;
    expect(cab.linha).toBe(1);
    expect(cab.colunas).toMatchObject({ data: 0, pedido: 1, cliente: 2, telefone: 3, email: 4, total: 8, status: 11, whatsapp: 12, origem: 13 });
    expect(acharCabecalho([["a", "b"]])).toBeNull();
  });

  it("acha a linha do pedido", () => {
    const valores = [CABECALHO, ["x", 137567809], ["x", "VE-abc123"]];
    const cab = acharCabecalho(valores)!;
    expect(acharLinhaDoPedido(valores, cab, "VE-abc123")).toBe(3);
    expect(acharLinhaDoPedido(valores, cab, "VE-outro")).toBeNull();
  });

  it("quem não pagou entra como Abandonou o checkout, sem WhatsApp", () => {
    const v = valoresDaVenda(aluno);
    expect(v).toMatchObject({ status: "Abandonou o checkout", total: 397, cliente: "Maria Silva", origem: "Tráfego (GanchoA)" });
    expect(v.whatsapp).toBeUndefined();
    expect(v.pagamento).toBeUndefined();
  });

  it("paga com o valor cobrado, forma e parcelas; nunca Pendente no WhatsApp", () => {
    const pago = { ...aluno, status: "PAGO", formaPagamento: "credit_card", parcelas: 12, valorPagoCentavos: 47640 };
    expect(valoresDaVenda(pago, "Enviado 01/01 10:06")).toMatchObject({
      status: "Paga",
      total: 476.4,
      pagamento: "Cartão de crédito",
      parcelas: 12,
      whatsapp: "Enviado 01/01 10:06",
    });
    expect(valoresDaVenda(pago, "Pendente").whatsapp).toBe("Enviado");
  });

  it("formatos", () => {
    expect(dataPlanilha(new Date("2027-01-01T13:05:00Z"))).toBe("01/01/2027 10:05");
    expect(textoEnviado(new Date("2027-01-01T13:05:00Z"))).toBe("Enviado 01/01 10:05");
    expect(telefonePlanilha("5511987654321")).toBe("+55 11 98765 4321");
    expect(protegerTexto("+55 11")).toBe("'+55 11");
    expect(protegerTexto("=HYPERLINK()")).toBe("'=HYPERLINK()");
    expect(protegerTexto("Maria")).toBe("Maria");
    expect(protegerTexto(397)).toBe(397);
    expect(letraColuna(0)).toBe("A");
    expect(letraColuna(13)).toBe("N");
    expect(letraColuna(26)).toBe("AA");
  });
});
