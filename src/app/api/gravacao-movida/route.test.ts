import { beforeEach, describe, expect, it, vi } from "vitest";

const proc = vi.hoisted(() => ({ processarGravacaoMovida: vi.fn() }));
vi.mock("@/lib/whatsapp/avisoGravacaoEnvio", () => proc);

import { POST } from "./route";

const CORPO = { pastaId: "1AbC_dEf-GhIjKlMnOpQ", nomeArquivo: "Ana Souza (7/12) - Recording", dataHoraGravacao: "2026-12-15T17:50:00Z" };

const chamar = (segredo?: string, corpo: unknown = CORPO) =>
  POST(
    new Request("http://x/api/gravacao-movida", {
      method: "POST",
      headers: segredo ? { "x-cron-secret": segredo } : {},
      body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
    }) as never
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", "s3gr3do");
  proc.processarGravacaoMovida.mockResolvedValue({ situacao: "enviado", agendamentoId: "ag1" });
});

describe("POST /api/gravacao-movida", () => {
  it("sem o x-cron-secret certo: 401 e nada roda", async () => {
    expect((await chamar()).status).toBe(401);
    expect((await chamar("errado")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await chamar("")).status).toBe(401);
    expect(proc.processarGravacaoMovida).not.toHaveBeenCalled();
  });

  it("corpo inválido: 400", async () => {
    expect((await chamar("s3gr3do", "não é json")).status).toBe(400);
    expect((await chamar("s3gr3do", { ...CORPO, pastaId: "" })).status).toBe(400);
    expect((await chamar("s3gr3do", { ...CORPO, pastaId: "../x" })).status).toBe(400);
    expect((await chamar("s3gr3do", { ...CORPO, nomeArquivo: " " })).status).toBe(400);
    expect((await chamar("s3gr3do", { ...CORPO, dataHoraGravacao: "ontem" })).status).toBe(400);
    expect(proc.processarGravacaoMovida).not.toHaveBeenCalled();
  });

  it("ok: 200 com a situação; passa a data como Date", async () => {
    const res = await chamar("s3gr3do");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, situacao: "enviado", agendamentoId: "ag1" });
    expect(proc.processarGravacaoMovida).toHaveBeenCalledWith({
      pastaId: CORPO.pastaId,
      nomeArquivo: CORPO.nomeArquivo,
      dataHoraGravacao: new Date(CORPO.dataHoraGravacao),
    });
  });

  it("não achou a sessão ou já enviado: 200 (o Apps Script não repete)", async () => {
    proc.processarGravacaoMovida.mockResolvedValue({ situacao: "nao_encontrada", motivo: "nenhuma_sessao" });
    expect((await chamar("s3gr3do")).status).toBe(200);
  });

  it("Meta recusou: 502 com ok:false", async () => {
    proc.processarGravacaoMovida.mockResolvedValue({ situacao: "falha_envio", agendamentoId: "ag1", motivo: "x" });
    const res = await chamar("s3gr3do");
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false });
  });

  it("erro inesperado: 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    proc.processarGravacaoMovida.mockRejectedValue(new Error("db"));
    expect((await chamar("s3gr3do")).status).toBe(500);
  });
});
