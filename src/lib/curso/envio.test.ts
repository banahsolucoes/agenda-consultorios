import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { textoAvisoVenda } from "./envio";

const aluno = { nome: "Maria Silva", email: "maria@email.com", telefone: "5511987654321" };

describe("textoAvisoVenda", () => {
  it("sem Zap: pede para liberar na mão", () => {
    const t = textoAvisoVenda(aluno);
    expect(t).toContain("maria@email.com");
    expect(t).toContain("Libere o acesso na Kiwify");
  });

  it("Zap aceitou: pede só para conferir; Zap falhou: pede para liberar na mão", () => {
    expect(textoAvisoVenda(aluno, "zap")).toContain("pelo Zapier");
    expect(textoAvisoVenda(aluno, "falhou")).toContain("libere o acesso na Kiwify");
  });
});
