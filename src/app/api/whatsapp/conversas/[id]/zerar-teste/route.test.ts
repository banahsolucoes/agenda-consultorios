import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({ conversaWhatsapp: { findUnique: vi.fn(), update: vi.fn() } }));
const auth = vi.hoisted(() => ({ getUsuarioLogado: vi.fn() }));
const auditoria = vi.hoisted(() => ({ registrarLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/auth", () => auth);
vi.mock("@/lib/auditoria", () => auditoria);

import { POST } from "./route";

const chamar = (id = "c1") => POST(new Request("http://x") as never, { params: Promise.resolve({ id }) });
const admin = { id: "u1", clinicaId: "cli1", papel: "ADMIN" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("WHATSAPP_LEAD_TESTE_NUMEROS", "5511950329645");
  auth.getUsuarioLogado.mockResolvedValue(admin);
  prisma.conversaWhatsapp.findUnique.mockResolvedValue({
    id: "c1",
    clinicaId: "cli1",
    telefone: "5511950329645",
    estado: "aguardando_humano",
    modo: "LEAD",
    zeradoEm: null,
  });
});

describe("POST /api/whatsapp/conversas/[id]/zerar-teste", () => {
  it("ADMIN + número de teste: volta para aberta, grava zeradoEm e registra no log", async () => {
    const res = await chamar();
    expect(res.status).toBe(200);
    const data = prisma.conversaWhatsapp.update.mock.calls[0][0];
    expect(data.where).toEqual({ id: "c1" });
    expect(data.data.estado).toBe("aberta");
    expect(data.data.zeradoEm).toBeInstanceOf(Date);
    expect(auditoria.registrarLog).toHaveBeenCalledWith(
      "cli1",
      "u1",
      "WHATSAPP_ZERAR_CONVERSA_TESTE",
      expect.stringContaining('telefone 5511950329645, modo LEAD, conversa c1, estado anterior "aguardando_humano"')
    );
  });

  it("número que não é de teste: 403 e nada muda, mesmo para ADMIN", async () => {
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ id: "c1", clinicaId: "cli1", telefone: "5511988887777", estado: "aberta", modo: "LEAD", zeradoEm: null });
    expect((await chamar()).status).toBe(403);
    expect(prisma.conversaWhatsapp.update).not.toHaveBeenCalled();
    expect(auditoria.registrarLog).not.toHaveBeenCalled();
  });

  it("não ADMIN: 403", async () => {
    auth.getUsuarioLogado.mockResolvedValue({ ...admin, papel: "OPERADOR" });
    expect((await chamar()).status).toBe(403);
    expect(prisma.conversaWhatsapp.update).not.toHaveBeenCalled();
  });

  it("sem login: 401; conversa de outra clínica: 404", async () => {
    auth.getUsuarioLogado.mockResolvedValueOnce(null);
    expect((await chamar()).status).toBe(401);
    auth.getUsuarioLogado.mockResolvedValueOnce({ ...admin, clinicaId: "outra" });
    expect((await chamar()).status).toBe(404);
    expect(prisma.conversaWhatsapp.update).not.toHaveBeenCalled();
  });
});
