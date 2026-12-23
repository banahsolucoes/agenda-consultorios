import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Drive, banco, planilha e fila simulados. criarPastaPacienteDrive é a real:
// só o cliente do Drive (files.create) é falso.
const m = vi.hoisted(() => ({
  prisma: {
    clinica: { findUnique: vi.fn(), update: vi.fn() },
    paciente: { create: vi.fn(), updateMany: vi.fn() },
  },
  filesCreate: vi.fn(),
  obterDrive: vi.fn(),
  lerPlanilha: vi.fn(),
  registrarLog: vi.fn(),
  enfileirarPastaDrive: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: m.prisma }));
vi.mock("@/lib/auth", () => ({ getUsuarioLogado: async () => ({ id: "u1", clinicaId: "cli", papel: "OPERADOR" }) }));
vi.mock("@/lib/auditoria", () => ({ registrarLog: m.registrarLog }));
vi.mock("@/lib/sincronizacao", () => ({ enfileirarPastaDrive: m.enfileirarPastaDrive }));
vi.mock("@/lib/importacao", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/importacao")>()),
  lerEDeduplicarPlanilha: m.lerPlanilha,
}));
vi.mock("@/lib/google", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google")>()),
  obterDriveDaClinica: m.obterDrive,
}));

import { POST } from "./route";

const ANA = { nome: "Ana Souza Lima", cpf: "111.111.111-11", status: "novo" };
const BIA = { nome: "Bia Reis", cpf: "222.222.222-22", status: "novo" };

async function importar(registros: { nome: string; cpf: string; status: string }[]) {
  m.lerPlanilha.mockResolvedValue({ registros });
  const res = await POST(
    new NextRequest("http://x/api/importacao/executar", {
      method: "POST",
      // clinicaId no body tem que ser ignorado.
      body: JSON.stringify({ cpfs: registros.map((r) => r.cpf), clinicaId: "outra" }),
    })
  );
  return { status: res.status, corpo: await res.json() };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.prisma.clinica.findUnique.mockResolvedValue({ id: "cli", googleConectado: true, pastaRaizDriveId: "raiz" });
  m.prisma.paciente.create.mockImplementation(async ({ data }) => ({ ...data, id: `id-${data.cpf}` }));
  m.enfileirarPastaDrive.mockResolvedValue(true);
  m.obterDrive.mockResolvedValue({ files: { create: m.filesCreate } });
  m.filesCreate.mockImplementation(async ({ requestBody }) => ({
    data: { id: "f", webViewLink: `https://drive/${requestBody.name}` },
  }));
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/importacao/executar — pasta do Drive", () => {
  it("paciente novo: cria a pasta na raiz da clínica e salva o link", async () => {
    const { status, corpo } = await importar([ANA]);
    expect(status).toBe(200);
    expect(corpo).toMatchObject({ criados: 1, pastasNaoCriadas: [], pastasNaFila: 0 });
    expect(m.filesCreate).toHaveBeenCalledTimes(1);
    expect(m.filesCreate.mock.calls[0][0].requestBody).toMatchObject({ name: "Ana Souza Lima", parents: ["raiz"] });
    expect(m.prisma.clinica.findUnique).toHaveBeenCalledWith({ where: { id: "cli" } });
    expect(m.prisma.paciente.updateMany).toHaveBeenCalledWith({
      where: { id: "id-11111111111", clinicaId: "cli", pastaDriveUrl: null },
      data: { pastaDriveUrl: "https://drive/Ana Souza Lima" },
    });
    expect(m.enfileirarPastaDrive).not.toHaveBeenCalled();
  });

  it("paciente que já existia na planilha: não cria pasta nem altera o link", async () => {
    const { corpo } = await importar([{ ...ANA, status: "existente" }]);
    expect(corpo).toMatchObject({ criados: 0, pastasNaoCriadas: [] });
    expect(m.filesCreate).not.toHaveBeenCalled();
    expect(m.prisma.paciente.updateMany).not.toHaveBeenCalled();
  });

  it("CPF cadastrado por outra pessoa durante a importação (P2002): não cria pasta", async () => {
    m.prisma.paciente.create.mockRejectedValue({ code: "P2002" });
    const { corpo } = await importar([ANA]);
    expect(corpo).toMatchObject({ criados: 0, pulados: 1, pastasNaoCriadas: [] });
    expect(m.filesCreate).not.toHaveBeenCalled();
  });

  it("falha do Drive em um: importa todos, avisa só o que falhou e registra no log", async () => {
    m.filesCreate.mockRejectedValueOnce(new Error("sem permissão"));
    const { status, corpo } = await importar([ANA, BIA]);
    expect(status).toBe(200);
    expect(corpo).toMatchObject({ criados: 2, erros: 0, pastasNaoCriadas: ["Ana Souza Lima"] });
    expect(m.prisma.paciente.updateMany).toHaveBeenCalledTimes(1);
    expect(m.enfileirarPastaDrive).toHaveBeenCalledExactlyOnceWith("cli", "id-11111111111");
    const log = m.registrarLog.mock.calls.find((c) => c[2] === "IMPORTACAO_PASTA_DRIVE_FALHA");
    expect(log?.[3]).toContain("Ana Souza Lima");
    expect(log?.[3]).toContain("sem permissão");
  });

  it("falha do Drive e da fila: não promete nova tentativa", async () => {
    m.filesCreate.mockRejectedValue(new Error("fora do ar"));
    m.enfileirarPastaDrive.mockResolvedValue(false);
    const { corpo } = await importar([ANA]);
    expect(corpo).toMatchObject({ criados: 1, pastasNaoCriadas: [], pastasSemNovaTentativa: ["Ana Souza Lima"] });
  });

  it("conexão com o Google cai: importa e avisa todos", async () => {
    m.obterDrive.mockRejectedValue(new Error("invalid_grant"));
    const { status, corpo } = await importar([ANA, BIA]);
    expect(status).toBe(200);
    expect(corpo).toMatchObject({ criados: 2, pastasNaoCriadas: ["Ana Souza Lima", "Bia Reis"] });
  });

  it("clínica sem pasta-mãe configurada: importa sem pasta e sem aviso", async () => {
    m.prisma.clinica.findUnique.mockResolvedValue({ id: "cli", googleConectado: true, pastaRaizDriveId: null });
    const { corpo } = await importar([ANA]);
    expect(corpo).toMatchObject({ criados: 1, pastasNaoCriadas: [], pastasNaFila: 0 });
    expect(m.filesCreate).not.toHaveBeenCalled();
  });

  it("tempo esgotado: as pastas restantes vão para a fila", async () => {
    let agora = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => agora);
    m.filesCreate.mockImplementationOnce(async () => {
      agora += 41_000;
      return { data: { id: "f", webViewLink: "https://drive/a" } };
    });
    const { corpo } = await importar([ANA, BIA]);
    expect(corpo).toMatchObject({ criados: 2, pastasNaoCriadas: [], pastasNaFila: 1 });
    expect(m.filesCreate).toHaveBeenCalledTimes(1);
    expect(m.enfileirarPastaDrive).toHaveBeenCalledExactlyOnceWith("cli", "id-22222222222");
  });
});
