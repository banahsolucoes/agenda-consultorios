import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Importação + worker reais, com Drive falso e banco em memória: cobre o
// caminho completo "falhou na importação → fila → nova tentativa".
type Item = {
  id: string; clinicaId: string; tipo: string; payload: { pacienteId: string };
  status: string; tentativas: number; proximaTentativaEm: Date; ultimoErro: string | null;
};
const m = vi.hoisted(() => ({
  fila: [] as unknown[],
  paciente: { id: "p1", clinicaId: "cli", nome: "Ana Souza", pastaDriveUrl: null as string | null },
  clinica: {} as Record<string, unknown>,
  filesCreate: vi.fn(),
}));
const fila = m.fila as Item[];

vi.mock("@/lib/prisma", () => {
  const itens = m.fila as Item[];
  const sincronizacaoPendente = {
    findFirst: async ({ where }: { where: { clinicaId: string; tipo: string; status: { in: string[] }; payload: { equals: string } } }) =>
      itens.find(
        (i) =>
          i.clinicaId === where.clinicaId &&
          i.tipo === where.tipo &&
          where.status.in.includes(i.status) &&
          i.payload.pacienteId === where.payload.equals
      ) ?? null,
    create: async ({ data }: { data: Partial<Item> }) => {
      itens.push({
        id: `i${itens.length + 1}`, status: "PENDENTE", tentativas: 0, ultimoErro: null,
        proximaTentativaEm: new Date(), ...data,
      } as Item);
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Item> }) =>
      Object.assign(itens.find((i) => i.id === where.id)!, data),
    updateMany: async () => ({ count: 0 }), // recuperarTravados
  };
  return {
    prisma: {
      sincronizacaoPendente,
      $transaction: async (fn: (tx: unknown) => unknown) => fn({ sincronizacaoPendente, $queryRaw: async () => [] }),
      // reivindicarLote
      $queryRaw: async () => {
        const lote = itens.filter((i) => i.status === "PENDENTE" && i.proximaTentativaEm.getTime() <= Date.now());
        lote.forEach((i) => (i.status = "PROCESSANDO"));
        return lote.map((i) => ({ ...i }));
      },
      clinica: {
        findUnique: async () => m.clinica,
        update: async ({ data }: { data: object }) => Object.assign(m.clinica, data),
      },
      paciente: {
        findUnique: async () => ({ ...m.paciente }),
        updateMany: async ({ where, data }: { where: { pastaDriveUrl: null }; data: { pastaDriveUrl: string } }) => {
          if (m.paciente.pastaDriveUrl !== where.pastaDriveUrl) return { count: 0 };
          m.paciente.pastaDriveUrl = data.pastaDriveUrl;
          return { count: 1 };
        },
      },
    },
  };
});
vi.mock("@/lib/google", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google")>()),
  obterDriveDaClinica: async () => ({ files: { create: m.filesCreate } }),
}));

import { criarPastasPacientesImportados } from "./pastaDriveImportacao";
import { enfileirarPastaDrive, processarPendentes } from "./sincronizacao";

const importar = () => criarPastasPacientesImportados("cli", [{ id: "p1", nome: "Ana Souza" }], Date.now() + 40_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  fila.length = 0;
  m.paciente.pastaDriveUrl = null;
  m.clinica = { id: "cli", googleConectado: true, pastaRaizDriveId: "raiz" };
  m.filesCreate.mockReset();
  m.filesCreate.mockRejectedValue(new Error("Drive fora do ar"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("pasta do Drive que falhou na importação", () => {
  it("falha e depois funciona: a fila cria a pasta e salva o link", async () => {
    expect(await importar()).toMatchObject({ naoCriadas: ["Ana Souza"], semNovaTentativa: [] });
    expect(fila).toHaveLength(1);

    m.filesCreate.mockResolvedValue({ data: { id: "f", webViewLink: "https://drive/ana" } });
    await processarPendentes(25);
    expect(m.paciente.pastaDriveUrl).toBe("https://drive/ana");
    expect(fila[0].status).toBe("CONCLUIDO");

    // Nada mais a fazer: não cria uma segunda pasta.
    await processarPendentes(25);
    expect(m.filesCreate).toHaveBeenCalledTimes(2);
  });

  it("link colado antes da nova tentativa: não cria pasta e encerra o pedido", async () => {
    await importar();
    m.paciente.pastaDriveUrl = "https://drive/manual";
    m.filesCreate.mockClear();
    await processarPendentes(25);
    expect(m.filesCreate).not.toHaveBeenCalled();
    expect(fila[0].status).toBe("CONCLUIDO");
    expect(m.paciente.pastaDriveUrl).toBe("https://drive/manual");
  });

  it("link colado durante a chamada ao Drive: não é sobrescrito", async () => {
    await importar();
    m.filesCreate.mockImplementation(async () => {
      m.paciente.pastaDriveUrl = "https://drive/manual";
      return { data: { id: "f", webViewLink: "https://drive/ana" } };
    });
    await processarPendentes(25);
    expect(m.paciente.pastaDriveUrl).toBe("https://drive/manual");
  });

  it("todas as tentativas falham: vira FALHA (contador de Integrações) e para", async () => {
    await importar();
    m.filesCreate.mockClear();
    for (let i = 0; i < 10; i++) {
      await processarPendentes(25);
      vi.advanceTimersByTime(6 * 60 * 60_000);
    }
    expect(m.filesCreate).toHaveBeenCalledTimes(6); // limite atual da fila: 1 + 5 novas tentativas
    expect(fila).toHaveLength(1);
    expect(fila[0]).toMatchObject({ status: "FALHA", tentativas: 6 });
    expect(fila[0].ultimoErro).toContain("Drive fora do ar");
    expect(m.clinica.googleUltimoErro).toContain("Drive fora do ar");
  });

  it("não deixa dois pedidos abertos para o mesmo paciente", async () => {
    await importar();
    expect(await enfileirarPastaDrive("cli", "p1")).toBe(true);
    expect(fila).toHaveLength(1);
  });
});
