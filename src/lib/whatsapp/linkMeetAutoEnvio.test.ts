import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  agendamento: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  canalWhatsApp: { findUnique: vi.fn() },
  conversaWhatsapp: { findUnique: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { findFirst: vi.fn(), create: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarMensagemLivre: vi.fn() }));
const notificacao = vi.hoisted(() => ({ enviarNotificacaoHumano: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/ia/responderWhatsapp", () => notificacao);

import { agendarLinkMeetAposSim, enviarLinkMeetDaSessao, processarLinksMeet } from "./linkMeetAutoEnvio";

const LIGADA = { WHATSAPP_LINK_MEET_AUTO_ATIVO: "true" };
const sp = (iso: string) => new Date(`${iso}-03:00`);
const inicio = sp("2099-12-02T15:00:00");
const oitoHoras = sp("2099-12-02T08:00:00");
const canalRegistro = { id: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };
const canal = { tipo: "LEAD", canalId: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };

function sessao(mudanca: Record<string, unknown> = {}) {
  return {
    id: "ag1",
    clinicaId: "cli1",
    inicio,
    status: "AGENDADA",
    arquivada: false,
    confirmada: true,
    linkMeet: "https://meet.google.com/abc",
    numeroSessao: 3,
    totalPacote: 4,
    linkMeetEnvioPrevistoEm: null,
    linkMeetEnviadoEm: null,
    tipoSessao: { ehOnline: true, ehAtendimentoUnico: false },
    paciente: { nome: "Ana Souza", tipoSessao: null },
    clinica: { templateMeet: "Oi {nome}! {data} {hora}\nSessão {numero}/{total}\n{link}" },
    ...mudanca,
  };
}

const conversaLead = {
  id: "conv1",
  telefone: "5511987654321",
  janelaAbertaAte: sp("2099-12-02T14:00:00"),
  canalWhatsAppId: "canal1",
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.agendamento.findUnique.mockResolvedValue(sessao());
  prisma.agendamento.findMany.mockResolvedValue([]);
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  prisma.canalWhatsApp.findUnique.mockResolvedValue(canalRegistro);
  prisma.conversaWhatsapp.findUnique.mockResolvedValue({ janelaAbertaAte: conversaLead.janelaAbertaAte });
  prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ conversa: conversaLead });
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "wamid.link" });
});

describe("agendarLinkMeetAposSim", () => {
  const agoraVespera = sp("2099-12-01T14:00:00");

  it("trava desligada → não agenda nada", async () => {
    expect(await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: {} })).toEqual({
      acao: "nada",
      motivo: "trava desligada",
    });
    expect(prisma.agendamento.findUnique).not.toHaveBeenCalled();
  });

  it("presencial → nada", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ tipoSessao: { ehOnline: false, ehAtendimentoUnico: false } }));
    expect((await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: LIGADA })).acao).toBe(
      "nada"
    );
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
  });

  it("sem tipo no agendamento usa o do paciente", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ tipoSessao: null, paciente: { nome: "Ana", tipoSessao: { ehOnline: true } } }));
    expect((await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: LIGADA })).acao).toBe(
      "agendado"
    );
  });

  it("sem linkMeet → nada (fluxo antigo das 9h cobre)", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ linkMeet: null }));
    const r = await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: LIGADA });
    expect(r).toEqual({ acao: "nada", motivo: "sem linkMeet" });
  });

  it("online com link → grava o previsto para 08:00, sem enviar agora", async () => {
    const r = await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: LIGADA });
    expect(r).toEqual({ acao: "agendado", plano: { quando: "agendado", em: oitoHoras, regra: "8h" } });
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith({
      where: { id: "ag1", linkMeetEnvioPrevistoEm: null, linkMeetEnviadoEm: null, status: "AGENDADA", confirmada: true, inicio },
      data: { linkMeetEnvioPrevistoEm: oitoHoras },
    });
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("já agendado/enviado → não regrava (idempotência)", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ linkMeetEnvioPrevistoEm: oitoHoras }));
    expect((await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: LIGADA })).acao).toBe(
      "nada"
    );
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
  });

  it("não cabe em 08:00 nem em janela − 1h → envia logo após o SIM", async () => {
    const agora = sp("2099-12-02T10:00:00");
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ janelaAbertaAte: sp("2099-12-03T10:00:00") });
    prisma.agendamento.findUnique
      .mockResolvedValueOnce(sessao())
      .mockResolvedValueOnce(sessao({ linkMeetEnvioPrevistoEm: agora }));
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({
      conversa: { ...conversaLead, janelaAbertaAte: sp("2099-12-03T10:00:00") },
    });
    const r = await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora, env: LIGADA });
    expect(r).toEqual({ acao: "enviado_agora" });
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toEqual({ linkMeetEnvioPrevistoEm: agora });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(1);
  });

  it("erro de banco → nunca lança", async () => {
    prisma.agendamento.findUnique.mockRejectedValue(new Error("db fora"));
    expect((await agendarLinkMeetAposSim({ agendamentoId: "ag1", conversaId: "conv1", agora: agoraVespera, env: LIGADA })).acao).toBe(
      "nada"
    );
  });
});

describe("enviarLinkMeetDaSessao", () => {
  const agora = sp("2099-12-02T08:02:00");
  beforeEach(() => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ linkMeetEnvioPrevistoEm: oitoHoras }));
  });

  it("janela aberta → reserva, envia o templateMeet pelo canal do consultório e grava link_meet_dia", async () => {
    expect(await enviarLinkMeetDaSessao("ag1", agora)).toEqual({ resultado: "enviado" });
    expect(prisma.agendamento.updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: "ag1",
        linkMeetEnviadoEm: null,
        linkMeetEnvioPrevistoEm: oitoHoras,
        status: "AGENDADA",
        arquivada: false,
        confirmada: true,
        inicio,
      },
      data: { linkMeetEnviadoEm: expect.any(Date) },
    });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith(
      "5511987654321",
      "Oi Ana! 02/12 15:00\nSessão 3/4\nhttps://meet.google.com/abc",
      canal
    );
    expect(prisma.mensagemWhatsapp.create.mock.calls[0][0].data).toMatchObject({
      conversaId: "conv1",
      tipo: "link_meet_dia",
      respondidaPorIa: false,
      agendamentoId: "ag1",
      wamid: "wamid.link",
    });
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });

  it("janela fechada → não envia, libera o previsto e avisa a equipe", async () => {
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ conversa: { ...conversaLead, janelaAbertaAte: sp("2099-12-02T07:00:00") } });
    expect(await enviarLinkMeetDaSessao("ag1", agora)).toEqual({ resultado: "falha", motivo: "janela fechada" });
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith({
      where: { id: "ag1", linkMeetEnvioPrevistoEm: oitoHoras, linkMeetEnviadoEm: null },
      data: { linkMeetEnvioPrevistoEm: null },
    });
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("Link do Meet não enviado: janela fechada"));
  });

  it("já enviado → pulado, sem reenviar", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ linkMeetEnvioPrevistoEm: oitoHoras, linkMeetEnviadoEm: oitoHoras }));
    expect(await enviarLinkMeetDaSessao("ag1", agora)).toEqual({ resultado: "pulado", motivo: "já enviado" });
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("execução concorrente já reservou → pulado, sem reenviar", async () => {
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });
    expect((await enviarLinkMeetDaSessao("ag1", agora)).resultado).toBe("pulado");
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("desconfirmada → pulado e previsto liberado, sem aviso", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ linkMeetEnvioPrevistoEm: oitoHoras, confirmada: false }));
    expect(await enviarLinkMeetDaSessao("ag1", agora)).toEqual({ resultado: "pulado", motivo: "sessão não está mais confirmada" });
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { linkMeetEnvioPrevistoEm: null } })
    );
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });

  it("erro da Meta → desfaz a reserva (e o previsto) e avisa a equipe", async () => {
    envio.enviarMensagemLivre.mockResolvedValue({ sucesso: false, erro: "(#131047) janela expirada" });
    expect(await enviarLinkMeetDaSessao("ag1", agora)).toEqual({ resultado: "falha", motivo: "(#131047) janela expirada" });
    expect(prisma.agendamento.updateMany).toHaveBeenLastCalledWith({
      where: { id: "ag1", linkMeetEnviadoEm: expect.any(Date) },
      data: { linkMeetEnviadoEm: null, linkMeetEnvioPrevistoEm: null },
    });
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("falha no envio"));
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });

  it("conversa da confirmação em outro canal → não envia", async () => {
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ conversa: { ...conversaLead, canalWhatsAppId: null } });
    expect((await enviarLinkMeetDaSessao("ag1", agora)).resultado).toBe("falha");
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });
});

describe("processarLinksMeet (cron)", () => {
  it("trava desligada → não consulta nada", async () => {
    expect(await processarLinksMeet(oitoHoras, {})).toMatchObject({ ativo: false, avaliados: 0 });
    expect(prisma.agendamento.findMany).not.toHaveBeenCalled();
  });

  it("só pega envios vencidos e ainda não enviados", async () => {
    const agora = sp("2099-12-02T08:02:00");
    prisma.agendamento.findMany.mockResolvedValue([{ id: "ag1" }]);
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ linkMeetEnvioPrevistoEm: oitoHoras }));
    const r = await processarLinksMeet(agora, LIGADA);
    expect(prisma.agendamento.findMany.mock.calls[0][0].where).toEqual({
      linkMeetEnvioPrevistoEm: { lte: agora },
      linkMeetEnviadoEm: null,
    });
    expect(r).toMatchObject({ ativo: true, avaliados: 1, enviados: 1, falhas: [] });
  });
});
