import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const prisma = vi.hoisted(() => ({
  agendamento: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/provider", () => ({ getProvider: () => ({}) }));

import { GET } from "./route";

// Link do Meet do dia (número da agenda) × link automático do canal do
// consultório (§10.18): o fluxo antigo pula a sessão que o novo já enviou e,
// com a trava ligada, também a que ele ainda vai enviar.
function chamar() {
  return GET(new NextRequest("http://x/api/cron/whatsapp-lembretes", { headers: { authorization: "Bearer segredo" } }));
}

function filtroDoLinkDoDia() {
  // Com o 48h desligado, a única busca é a das sessões do dia com link.
  return prisma.agendamento.findMany.mock.calls[0][0].where;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "segredo");
  prisma.agendamento.findMany.mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/cron/whatsapp-lembretes — link do Meet do dia", () => {
  it("trava do link automático desligada → pula só quem já recebeu o link pelo fluxo novo", async () => {
    vi.stubEnv("WHATSAPP_LINK_MEET_AUTO_ATIVO", "");
    await chamar();
    const where = filtroDoLinkDoDia();
    expect(where.linkMeetEnviadoEm).toBeNull();
    expect(where).not.toHaveProperty("linkMeetEnvioPrevistoEm");
  });

  it("trava ligada → pula também quem tem envio previsto pelo fluxo novo", async () => {
    vi.stubEnv("WHATSAPP_LINK_MEET_AUTO_ATIVO", "true");
    await chamar();
    const where = filtroDoLinkDoDia();
    expect(where.linkMeetEnviadoEm).toBeNull();
    expect(where.linkMeetEnvioPrevistoEm).toBeNull();
    expect(where.linkMeet).toEqual({ not: null });
  });
});
