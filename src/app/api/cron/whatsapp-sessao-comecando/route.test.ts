import { beforeEach, describe, expect, it, vi } from "vitest";

const proc = vi.hoisted(() => ({ processarSessaoComecando: vi.fn() }));
vi.mock("@/lib/whatsapp/sessaoComecandoEnvio", () => proc);

import { GET } from "./route";

const chamar = (segredo?: string) =>
  GET(new Request("http://x/api/cron/whatsapp-sessao-comecando", { headers: segredo ? { "x-cron-secret": segredo } : {} }) as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "s3gr3do");
  proc.processarSessaoComecando.mockResolvedValue({ ativo: false, avaliados: 0, enviados: 0, pulados: [], falhas: [] });
});

describe("GET /api/cron/whatsapp-sessao-comecando", () => {
  it("sem o x-cron-secret certo: 401 e nada roda", async () => {
    expect((await chamar()).status).toBe(401);
    expect((await chamar("errado")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await chamar("")).status).toBe(401);
    expect(proc.processarSessaoComecando).not.toHaveBeenCalled();
  });

  it("com o segredo: roda e devolve o resumo", async () => {
    const res = await chamar("s3gr3do");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ativo: false, avaliados: 0, enviados: 0, pulados: [], falhas: [] });
  });

  it("falha de banco: 200 com ok:false (o agendador não marca falha)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    proc.processarSessaoComecando.mockRejectedValue(new Error("db"));
    const res = await chamar("s3gr3do");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false });
  });
});
