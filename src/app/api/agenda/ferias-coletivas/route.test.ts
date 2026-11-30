import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { usuario, servidor } = vi.hoisted(() => ({
  usuario: { atual: null as null | { id: string; clinicaId: string; papel: string } },
  servidor: {
    calcularPreviaFerias: vi.fn(),
    aplicarFerias: vi.fn(),
    carregarUltimoLoteFerias: vi.fn(),
  },
}));
vi.mock("@/lib/auth", () => ({ getUsuarioLogado: async () => usuario.atual }));
vi.mock("@/lib/feriasColetivasServidor", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/feriasColetivasServidor")>()),
  ...servidor,
}));

import { GET, POST } from "./route";
import { ErroFerias } from "@/lib/feriasColetivasServidor";

function post(body: unknown) {
  return POST(new NextRequest("http://x/api/agenda/ferias-coletivas", { method: "POST", body: JSON.stringify(body) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  usuario.atual = { id: "u1", clinicaId: "cli", papel: "ADMIN" };
  servidor.carregarUltimoLoteFerias.mockResolvedValue(null);
});

describe("/api/agenda/ferias-coletivas — só ADMIN", () => {
  it.each(["PROFISSIONAL", "OPERADOR"])("%s → 403 na prévia e no aplicar", async (papel) => {
    usuario.atual = { id: "u1", clinicaId: "cli", papel };
    expect((await GET(new NextRequest("http://x/api/agenda/ferias-coletivas"))).status).toBe(403);
    expect((await post({ aPartirDe: "2099-12-18", semanas: 3, totalPrevia: 1 })).status).toBe(403);
    expect(servidor.aplicarFerias).not.toHaveBeenCalled();
  });

  it("prévia não devolve os movimentos internos", async () => {
    servidor.calcularPreviaFerias.mockResolvedValue({ totalSessoes: 1, movimentos: [{ agendamentoId: "s1" }] });
    const res = await GET(new NextRequest("http://x/api/agenda/ferias-coletivas?aPartirDe=2099-12-18&semanas=3"));
    const corpo = await res.json();
    expect(corpo.previa).toEqual({ totalSessoes: 1 });
    expect(servidor.calcularPreviaFerias.mock.calls[0][1]).toMatchObject({ semanas: 3, incluirMentoria: false });
  });

  it("aplicar sem o total da prévia → 400", async () => {
    expect((await post({ aPartirDe: "2099-12-18", semanas: 3 })).status).toBe(400);
    expect(servidor.aplicarFerias).not.toHaveBeenCalled();
  });

  it("erro de negócio vira status + detalhes", async () => {
    servidor.aplicarFerias.mockRejectedValue(new ErroFerias(409, "A agenda mudou desde a prévia"));
    const res = await post({ aPartirDe: "2099-12-18", semanas: 3, incluirMentoria: true, totalPrevia: 78 });
    expect(res.status).toBe(409);
    expect(servidor.aplicarFerias.mock.calls[0][0]).toMatchObject({ totalEsperado: 78, params: { incluirMentoria: true } });
  });
});
