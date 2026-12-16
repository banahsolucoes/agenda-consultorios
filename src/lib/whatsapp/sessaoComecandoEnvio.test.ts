import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  canalWhatsApp: { findUnique: vi.fn() },
  agendamento: { findMany: vi.fn(), updateMany: vi.fn() },
  conversaWhatsapp: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { create: vi.fn() },
  logAuditoria: { findFirst: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarTemplateCorpoBotaoUrl: vi.fn() }));
const auditoria = vi.hoisted(() => ({ registrarLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/auditoria", () => auditoria);

import { processarSessaoComecando } from "./sessaoComecandoEnvio";

const agora = new Date("2026-12-11T17:00:00Z");
const ATIVO = { WHATSAPP_SESSAO_COMECANDO_ATIVO: "true" };
const registro = { id: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };

function agendamento(extra: Record<string, unknown> = {}) {
  return {
    id: "ag1",
    inicio: new Date(agora.getTime() + 2 * 60_000),
    status: "AGENDADA",
    confirmada: true,
    arquivada: false,
    pacienteId: "p1",
    sessaoComecandoEnviadoEm: null,
    linkMeet: "https://meet.google.com/abc-defg-hij",
    tipoSessao: { ehOnline: true },
    paciente: { nome: "Ana Souza", telefone: "(11) 98888-7777", tipoSessao: null },
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  prisma.canalWhatsApp.findUnique.mockResolvedValue(registro);
  prisma.agendamento.findMany.mockResolvedValue([agendamento()]);
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  prisma.conversaWhatsapp.findMany.mockResolvedValue([{ id: "conv1", telefone: "5511988887777" }]);
  prisma.logAuditoria.findFirst.mockResolvedValue(null);
  envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: true, wamid: "wamid.x", waId: "5511988887777" });
});

describe("processarSessaoComecando", () => {
  it("desligado (padrão): não consulta nada nem envia", async () => {
    const r = await processarSessaoComecando(agora, {});
    expect(r.ativo).toBe(false);
    expect(prisma.agendamento.findMany).not.toHaveBeenCalled();
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("envia o modelo com botão, marca a sessão e grava no histórico da conversa do paciente", async () => {
    const r = await processarSessaoComecando(agora, ATIVO);
    expect(r).toMatchObject({ ativo: true, avaliados: 1, enviados: 1, falhas: [] });

    const busca = prisma.agendamento.findMany.mock.calls[0][0].where;
    expect(busca).toMatchObject({ status: "AGENDADA", confirmada: true, arquivada: false, sessaoComecandoEnviadoEm: null, pacienteId: { not: null } });
    expect(busca.inicio).toEqual({ gte: new Date(agora.getTime() + 60_000), lte: new Date(agora.getTime() + 180_000) });

    expect(prisma.agendamento.updateMany.mock.calls[0][0].where).toMatchObject({ id: "ag1", sessaoComecandoEnviadoEm: null });
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith(
      "5511988887777",
      "sessao_comecando",
      ["Ana"],
      "abc-defg-hij",
      expect.objectContaining({ tipo: "LEAD", canalId: "canal1" })
    );
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversaId: "conv1",
        direcao: "saida",
        tipo: "sessao_comecando",
        respondidaPorIa: false,
        agendamentoId: "ag1",
        wamid: "wamid.x",
        texto: expect.stringContaining("Olá, Ana! ✨ Sua sessão com a Dra. Pâmela já vai começar."),
      }),
    });
  });

  it("outra execução já reservou: não envia de novo", async () => {
    prisma.agendamento.updateMany.mockResolvedValueOnce({ count: 0 });
    const r = await processarSessaoComecando(agora, ATIVO);
    expect(r.enviados).toBe(0);
    expect(r.pulados).toEqual([{ agendamentoId: "ag1", motivo: "ja_enviado" }]);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("Meta recusou: desfaz a marca (pode tentar na próxima execução dentro da janela)", async () => {
    envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: false, erro: "template não aprovado" });
    const r = await processarSessaoComecando(agora, ATIVO);
    expect(r.falhas).toEqual([{ agendamentoId: "ag1", erro: "template não aprovado" }]);
    const desfazer = prisma.agendamento.updateMany.mock.calls[1][0];
    expect(desfazer.data).toEqual({ sessaoComecandoEnviadoEm: null });
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });

  it("sem link ou fora do padrão: não envia e registra no log uma vez só", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ linkMeet: "https://zoom.us/j/1" })]);
    const r = await processarSessaoComecando(agora, ATIVO);
    expect(r.pulados).toEqual([{ agendamentoId: "ag1", motivo: "link_fora_do_padrao" }]);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
    expect(auditoria.registrarLog).toHaveBeenCalledWith(
      "cli1",
      null,
      "WHATSAPP_SESSAO_COMECANDO_SEM_LINK",
      expect.stringContaining("link fora do padrão")
    );

    prisma.logAuditoria.findFirst.mockResolvedValue({ id: "log1" });
    await processarSessaoComecando(agora, ATIVO);
    expect(auditoria.registrarLog).toHaveBeenCalledTimes(1);
  });

  it("presencial: pula sem log de link", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ tipoSessao: { ehOnline: false } })]);
    const r = await processarSessaoComecando(agora, ATIVO);
    expect(r.pulados).toEqual([{ agendamentoId: "ag1", motivo: "nao_online" }]);
    expect(auditoria.registrarLog).not.toHaveBeenCalled();
  });

  it("sem conversa com o paciente: cria a conversa do consultório para gravar o aviso", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
    prisma.conversaWhatsapp.create.mockResolvedValue({ id: "nova" });
    await processarSessaoComecando(agora, ATIVO);
    expect(prisma.conversaWhatsapp.create.mock.calls[0][0].data).toMatchObject({
      clinicaId: "cli1",
      modo: "LEAD",
      canalWhatsAppId: "canal1",
      telefone: "5511988887777",
      pacienteId: "p1",
    });
    expect(prisma.mensagemWhatsapp.create.mock.calls[0][0].data.conversaId).toBe("nova");
  });
});
