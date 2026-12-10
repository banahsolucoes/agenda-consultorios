import { beforeEach, describe, expect, it, vi } from "vitest";

const { prisma, tx, disparar } = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    agendamento: { findMany: vi.fn(), update: vi.fn() },
    feriasColetivas: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    feriasColetivasSessao: { createMany: vi.fn() },
    feriasColetivasPacote: { createMany: vi.fn() },
    pacote: { updateMany: vi.fn(), update: vi.fn() },
    sincronizacaoPendente: { createMany: vi.fn() },
    logAuditoria: { create: vi.fn() },
  };
  const prisma = {
    ...tx,
    clinica: { findUnique: vi.fn() },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx, disparar: vi.fn() };
});
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/sincronizacao", () => ({ dispararProcessamentoImediato: disparar }));

import {
  ErroFerias,
  aplicarFerias,
  calcularPreviaFerias,
  carregarUltimoLoteFerias,
  desfazerFerias,
  filtroSessoesFerias,
} from "./feriasColetivasServidor";
import type { ParametrosFerias } from "./feriasColetivas";

const PARAMS: ParametrosFerias = {
  aPartirDeISO: "2026-12-18",
  aPartirDe: new Date("2026-12-18T03:00:00Z"),
  semanas: 3,
  incluirMentoria: false,
};
const AGORA = new Date("2026-11-30T15:00:00Z");

function linhaDb(id: string, inicio: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    inicio: new Date(inicio),
    duracaoMin: 45,
    status: "AGENDADA",
    confirmada: false,
    pacienteId: "pac-1",
    alunoId: null,
    pacoteId: "pct-1",
    numeroSessao: 1,
    googleEventId: "evt",
    paciente: { nome: "Ana" },
    aluno: null,
    pacote: { frequenciaSemanal: 1 },
    ...extra,
  };
}

const SESSOES = [
  linhaDb("s1", "2026-12-21T17:00:00Z", { confirmada: true }),
  linhaDb("s2", "2026-12-28T17:00:00Z", { status: "REAGENDADA", numeroSessao: 2 }),
  linhaDb("s3", "2026-12-22T13:00:00Z", { pacienteId: "pac-2", pacoteId: "pct-2", googleEventId: null, paciente: { nome: "Bruno" } }),
];

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
  prisma.clinica.findUnique.mockResolvedValue({ googleConectado: true });
  tx.feriasColetivas.create.mockResolvedValue({ id: "lote-1" });
});

describe("filtroSessoesFerias — recorte", () => {
  it("AGENDADA/REAGENDADA, não arquivada, início >= 00:00 SP, só paciente por padrão", () => {
    expect(filtroSessoesFerias("cli", PARAMS)).toEqual({
      clinicaId: "cli",
      inicio: { gte: new Date("2026-12-18T03:00:00Z") },
      status: { in: ["AGENDADA", "REAGENDADA"] },
      arquivada: false,
      OR: [{ pacienteId: { not: null } }],
    });
  });

  it("com mentoria marcada inclui as sessões de mentorado", () => {
    expect(filtroSessoesFerias("cli", { ...PARAMS, incluirMentoria: true }).OR).toEqual([
      { pacienteId: { not: null } },
      { alunoId: { not: null } },
    ]);
  });
});

describe("calcularPreviaFerias", () => {
  it("busca as fixas (sem as movidas) perto das novas datas e as demais sessões dos pacientes", async () => {
    prisma.agendamento.findMany
      .mockResolvedValueOnce(SESSOES)
      .mockResolvedValueOnce([{ id: "f1", inicio: new Date("2027-01-11T17:00:00Z"), duracaoMin: 45, paciente: { nome: "Davi" }, aluno: null }])
      .mockResolvedValueOnce([]);
    const previa = await calcularPreviaFerias("cli", PARAMS);
    const [, fixas, doPaciente] = prisma.agendamento.findMany.mock.calls.map((c) => c[0].where);
    expect(fixas.id).toEqual({ notIn: ["s1", "s2", "s3"] });
    expect(fixas.status).toEqual({ not: "CANCELADA" });
    expect(fixas.inicio.gte.toISOString()).toBe("2027-01-10T17:00:00.000Z"); // 1 dia antes da 1ª nova (seg 11/01 14:00 SP)
    expect(doPaciente.pacienteId).toEqual({ in: ["pac-1", "pac-2"] });
    expect(previa.totalSessoes).toBe(3);
    expect(previa.confirmadasPerdem).toBe(1);
    expect(previa.avisos.sobreposicao).toHaveLength(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("aplicarFerias", () => {
  it("move tudo numa transação: camposAoMudarInicio, status mantido, lote, validade, fila do Google e log", async () => {
    tx.agendamento.findMany.mockResolvedValue(SESSOES);
    const r = await aplicarFerias({ clinicaId: "cli", usuarioId: "u1", params: PARAMS, totalEsperado: 3 });

    expect(r).toEqual({ feriasId: "lote-1", totalSessoes: 3, totalPacientes: 2, totalPacotes: 2, semanas: 3 });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 60_000, maxWait: 10_000 });
    // lock da clínica + 1 por paciente
    expect(tx.$executeRaw).toHaveBeenCalledTimes(3);

    expect(tx.agendamento.update).toHaveBeenCalledTimes(3);
    const s1 = tx.agendamento.update.mock.calls.find((c) => c[0].where.id === "s1")![0].data;
    expect(s1).toEqual({
      inicio: new Date("2027-01-11T17:00:00Z"),
      confirmada: false,
      confirmacaoDiaEnviadaEm: null,
      confirmacaoDiaRespostaEm: null,
      confirmacaoDiaResposta: null,
      lembrete30EnviadoEm: null,
      linkMeetEnvioPrevistoEm: null,
      linkMeetEnviadoEm: null,
      sessaoComecandoEnviadoEm: null,
      googleSyncStatus: "PENDENTE",
    });
    // REAGENDADA continua REAGENDADA: o update nunca mexe no status.
    for (const [arg] of tx.agendamento.update.mock.calls) expect(arg.data).not.toHaveProperty("status");

    expect(tx.feriasColetivas.create.mock.calls[0][0].data).toEqual({
      clinicaId: "cli",
      usuarioId: "u1",
      aPartirDe: PARAMS.aPartirDe,
      semanas: 3,
      incluiuMentoria: false,
      totalSessoes: 3,
      totalPacientes: 2,
    });
    expect(tx.feriasColetivasSessao.createMany.mock.calls[0][0].data[0]).toEqual({
      feriasId: "lote-1",
      agendamentoId: "s1",
      inicioAntes: new Date("2026-12-21T17:00:00Z"),
      inicioDepois: new Date("2027-01-11T17:00:00Z"),
    });
    expect(tx.pacote.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pct-1", "pct-2"] } },
      data: { validadeExtraDias: { increment: 21 } },
    });
    expect(tx.feriasColetivasPacote.createMany.mock.calls[0][0].data).toEqual([
      { feriasId: "lote-1", pacoteId: "pct-1", diasAdicionados: 21 },
      { feriasId: "lote-1", pacoteId: "pct-2", diasAdicionados: 21 },
    ]);
    expect(tx.sincronizacaoPendente.createMany.mock.calls[0][0].data).toEqual([
      { clinicaId: "cli", tipo: "CALENDAR_ATUALIZAR", payload: { agendamentoId: "s1" } },
      { clinicaId: "cli", tipo: "CALENDAR_ATUALIZAR", payload: { agendamentoId: "s2" } },
      { clinicaId: "cli", tipo: "CALENDAR_CRIAR", payload: { agendamentoId: "s3" } },
    ]);
    const log = tx.logAuditoria.create.mock.calls[0][0].data;
    expect(log.acao).toBe("FERIAS_COLETIVAS");
    expect(log.detalhe).toContain("3 sessões de 2 pacientes em 3 semana(s), a partir de 18/12/2026");
    expect(log.detalhe).toContain("21/12 seg 14:00 → 11/01 seg 14:00");
    expect(disparar).toHaveBeenCalledTimes(1);
  });

  it("clínica sem Google: não enfileira nem marca PENDENTE", async () => {
    prisma.clinica.findUnique.mockResolvedValue({ googleConectado: false });
    tx.agendamento.findMany.mockResolvedValue(SESSOES);
    await aplicarFerias({ clinicaId: "cli", usuarioId: "u1", params: PARAMS, totalEsperado: 3 });
    expect(tx.sincronizacaoPendente.createMany).not.toHaveBeenCalled();
    for (const [arg] of tx.agendamento.update.mock.calls) expect(arg.data).not.toHaveProperty("googleSyncStatus");
    expect(disparar).not.toHaveBeenCalled();
  });

  it("total diferente do da prévia → 409 e nada é gravado", async () => {
    tx.agendamento.findMany.mockResolvedValue(SESSOES);
    const erro = await aplicarFerias({ clinicaId: "cli", usuarioId: "u1", params: PARAMS, totalEsperado: 2 }).catch((e) => e);
    expect(erro).toBeInstanceOf(ErroFerias);
    expect(erro.status).toBe(409);
    expect(tx.agendamento.update).not.toHaveBeenCalled();
    expect(tx.feriasColetivas.create).not.toHaveBeenCalled();
  });

  it("agenda mudou entre a leitura e os locks dos pacientes → 409", async () => {
    tx.agendamento.findMany.mockResolvedValueOnce(SESSOES).mockResolvedValueOnce([SESSOES[0], SESSOES[1], linhaDb("s9", "2026-12-23T17:00:00Z")]);
    const erro = await aplicarFerias({ clinicaId: "cli", usuarioId: "u1", params: PARAMS, totalEsperado: 3 }).catch((e) => e);
    expect(erro.status).toBe(409);
    expect(tx.agendamento.update).not.toHaveBeenCalled();
  });

  it("nenhuma sessão → 400", async () => {
    tx.agendamento.findMany.mockResolvedValue([]);
    const erro = await aplicarFerias({ clinicaId: "cli", usuarioId: "u1", params: PARAMS, totalEsperado: 1 }).catch((e) => e);
    expect(erro.status).toBe(400);
  });

  it("mentoria: sessão sem pacote não estende validade", async () => {
    tx.agendamento.findMany.mockResolvedValue([
      linhaDb("m1", "2026-12-23T13:00:00Z", { pacienteId: null, alunoId: "al", pacoteId: null, paciente: null, aluno: { nomeCompleto: "Mentorada" }, pacote: null }),
    ]);
    const r = await aplicarFerias({ clinicaId: "cli", usuarioId: "u1", params: { ...PARAMS, incluirMentoria: true }, totalEsperado: 1 });
    expect(r.totalPacientes).toBe(0);
    expect(tx.pacote.updateMany).not.toHaveBeenCalled();
    expect(tx.agendamento.update).toHaveBeenCalledTimes(1);
  });
});

function loteDb(extra: Record<string, unknown> = {}, sessoes?: unknown[]) {
  return {
    id: "lote-1",
    clinicaId: "cli",
    aPartirDe: PARAMS.aPartirDe,
    semanas: 3,
    incluiuMentoria: false,
    totalSessoes: 2,
    totalPacientes: 1,
    aplicadoEm: new Date("2026-11-30T14:00:00Z"),
    desfeitoEm: null,
    usuario: { nome: "Admin" },
    desfeitoPor: null,
    pacotes: [{ feriasId: "lote-1", pacoteId: "pct-1", diasAdicionados: 21 }],
    sessoes: sessoes ?? [
      {
        agendamentoId: "s1",
        inicioAntes: new Date("2026-12-21T17:00:00Z"),
        inicioDepois: new Date("2027-01-11T17:00:00Z"),
        agendamento: { id: "s1", inicio: new Date("2027-01-11T17:00:00Z"), status: "AGENDADA", arquivada: false, pacienteId: "pac-1", googleEventId: "evt", paciente: { nome: "Ana" }, aluno: null },
      },
      {
        agendamentoId: "s2",
        inicioAntes: new Date("2026-12-28T17:00:00Z"),
        inicioDepois: new Date("2027-01-18T17:00:00Z"),
        agendamento: { id: "s2", inicio: new Date("2027-01-18T17:00:00Z"), status: "CANCELADA", arquivada: false, pacienteId: "pac-1", googleEventId: null, paciente: { nome: "Ana" }, aluno: null },
      },
    ],
    ...extra,
  };
}

describe("carregarUltimoLoteFerias", () => {
  it("devolve o último lote com a avaliação do desfazer", async () => {
    prisma.feriasColetivas.findFirst.mockResolvedValue(loteDb());
    const r = await carregarUltimoLoteFerias("cli", AGORA);
    expect(prisma.feriasColetivas.findFirst.mock.calls[0][0]).toMatchObject({ where: { clinicaId: "cli" }, orderBy: { aplicadoEm: "desc" } });
    expect(r?.aplicadoPor).toBe("Admin");
    expect(r?.avaliacao).toEqual({ voltam: 1, ficam: [{ nome: "Ana", motivo: "status cancelada" }], bloqueios: [] });
  });

  it("lote desfeito: sem avaliação", async () => {
    prisma.feriasColetivas.findFirst.mockResolvedValue(loteDb({ desfeitoEm: AGORA, desfeitoPor: { nome: "Admin" } }));
    expect((await carregarUltimoLoteFerias("cli", AGORA))?.avaliacao).toBeNull();
  });
});

describe("desfazerFerias", () => {
  it("volta as intactas, devolve a validade, marca desfeito, enfileira e loga", async () => {
    tx.feriasColetivas.findFirst.mockResolvedValue(loteDb());
    const r = await desfazerFerias({ clinicaId: "cli", usuarioId: "u1", feriasId: "lote-1", agora: AGORA });

    expect(r).toEqual({ feriasId: "lote-1", voltaram: 1, ficaram: 1 });
    expect(tx.agendamento.update).toHaveBeenCalledTimes(1);
    expect(tx.agendamento.update.mock.calls[0][0]).toEqual({
      where: { id: "s1" },
      data: expect.objectContaining({ inicio: new Date("2026-12-21T17:00:00Z"), confirmada: false, googleSyncStatus: "PENDENTE" }),
    });
    expect(tx.pacote.update).toHaveBeenCalledWith({ where: { id: "pct-1" }, data: { validadeExtraDias: { decrement: 21 } } });
    expect(tx.feriasColetivas.update).toHaveBeenCalledWith({ where: { id: "lote-1" }, data: { desfeitoEm: AGORA, desfeitoPorId: "u1" } });
    expect(tx.sincronizacaoPendente.createMany.mock.calls[0][0].data).toEqual([
      { clinicaId: "cli", tipo: "CALENDAR_ATUALIZAR", payload: { agendamentoId: "s1" } },
    ]);
    expect(tx.logAuditoria.create.mock.calls[0][0].data.acao).toBe("FERIAS_COLETIVAS_DESFEITA");
    expect(disparar).toHaveBeenCalledTimes(1);
  });

  it("sessão movida à mão depois → 409 com a lista, nada muda", async () => {
    const lote = loteDb();
    (lote.sessoes[0] as { agendamento: { inicio: Date } }).agendamento.inicio = new Date("2027-01-12T17:00:00Z");
    tx.feriasColetivas.findFirst.mockResolvedValue(lote);
    const erro = await desfazerFerias({ clinicaId: "cli", usuarioId: "u1", feriasId: "lote-1", agora: AGORA }).catch((e) => e);
    expect(erro).toBeInstanceOf(ErroFerias);
    expect(erro.status).toBe(409);
    expect(erro.detalhes).toEqual([expect.stringContaining("foi movida depois das férias")]);
    expect(tx.agendamento.update).not.toHaveBeenCalled();
    expect(tx.pacote.update).not.toHaveBeenCalled();
    expect(tx.feriasColetivas.update).not.toHaveBeenCalled();
  });

  it("lote que não é o último → 409", async () => {
    tx.feriasColetivas.findFirst.mockResolvedValue(loteDb({ id: "lote-2" }));
    const erro = await desfazerFerias({ clinicaId: "cli", usuarioId: "u1", feriasId: "lote-1", agora: AGORA }).catch((e) => e);
    expect(erro.status).toBe(409);
    expect(erro.message).toContain("último lote");
  });

  it("já desfeito → 409", async () => {
    tx.feriasColetivas.findFirst.mockResolvedValue(loteDb({ desfeitoEm: AGORA }));
    const erro = await desfazerFerias({ clinicaId: "cli", usuarioId: "u1", feriasId: "lote-1", agora: AGORA }).catch((e) => e);
    expect(erro.status).toBe(409);
    expect(erro.message).toContain("já foi desfeito");
  });
});
