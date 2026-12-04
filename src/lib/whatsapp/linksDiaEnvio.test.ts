import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  agendamento: { findMany: vi.fn(), updateMany: vi.fn() },
  canalWhatsApp: { findUnique: vi.fn() },
  clinica: { findUnique: vi.fn() },
  conversaWhatsapp: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { create: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarMensagemLivre: vi.fn(), enviarTemplateCorpoBotaoUrl: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
// Só limitesDoDiaSP é usado; o módulo real puxa a IA e o webhook.
vi.mock("@/lib/whatsapp/confirmacaoDiaEnvio", async () => {
  const { criarDataSP } = await import("@/lib/timezone");
  return {
    limitesDoDiaSP: (d: string) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
      if (!m) return null;
      const inicio = criarDataSP(Number(m[1]), Number(m[2]), Number(m[3]), 0, 0, 0);
      return { inicio, fim: new Date(inicio.getTime() + 24 * 60 * 60 * 1000) };
    },
  };
});

import { enviarLinksDia, previaLinksDia } from "./linksDiaEnvio";
import { MOTIVO_JANELA_FECHADA_MODELO_INATIVO, MOTIVO_JA_RECEBEU } from "./linksDia";

const sp = (iso: string) => new Date(`${iso}-03:00`);
const agora = sp("2099-12-02T07:00:00");
const MODELO = { WHATSAPP_LINK_MEET_MODELO_ATIVO: "true" };
const canalRegistro = { id: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };
const canal = { tipo: "LEAD", canalId: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };
const templateMeet = "Olá {nome}!!! {data} às {hora}\n🔗 {link}\nSessão {numero}/{total}";

let seq = 0;
function sessao(m: Record<string, unknown> = {}) {
  seq++;
  return {
    id: `ag${seq}`,
    inicio: sp("2099-12-02T14:30:00"),
    status: "AGENDADA",
    confirmada: true,
    arquivada: false,
    pacienteId: `p${seq}`,
    linkMeet: "https://meet.google.com/abc-defg-hij",
    linkMeetEnviadoEm: null,
    numeroSessao: 3,
    totalPacote: 4,
    tipoSessao: { ehOnline: true, ehAtendimentoUnico: false },
    paciente: { nome: "Ana Souza", telefone: "(11) 98765-4321", tipoSessao: null },
    aluno: null,
    ...m,
  };
}

const conversaAberta = { id: "conv1", telefone: "551187654321", janelaAbertaAte: sp("2099-12-02T20:00:00"), modo: "LEAD" };

beforeEach(() => {
  vi.clearAllMocks();
  seq = 0;
  prisma.canalWhatsApp.findUnique.mockResolvedValue(canalRegistro);
  prisma.clinica.findUnique.mockResolvedValue({ templateMeet });
  prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
  prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
  prisma.conversaWhatsapp.create.mockResolvedValue({ id: "convNova" });
  prisma.agendamento.findMany.mockResolvedValue([]);
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "wamid.livre", waId: "551187654321" });
  envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: true, wamid: "wamid.modelo", waId: "5511987654321" });
});

describe("previaLinksDia", () => {
  it("separa quem recebe (com a via) de quem é pulado (com motivo)", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([conversaAberta]);
    prisma.agendamento.findMany.mockResolvedValue([
      sessao(), // janela aberta → livre
      sessao({ paciente: { nome: "Bia", telefone: "11 97777-0000", tipoSessao: null } }), // fechada → modelo
      sessao({ linkMeetEnviadoEm: sp("2099-12-02T08:00:00") }),
      sessao({ tipoSessao: { ehOnline: false, ehAtendimentoUnico: false } }),
      sessao({ linkMeet: null }),
      sessao({ confirmada: false }),
    ]);
    const p = await previaLinksDia("cli1", "2099-12-02", agora, MODELO);
    expect(p.erro).toBeUndefined();
    expect(p.enviar.map((l) => [l.agendamentoId, l.via, l.horario])).toEqual([
      ["ag1", "livre", "14h30"],
      ["ag2", "modelo", "14h30"],
    ]);
    expect(p.pulados.map((l) => [l.agendamentoId, l.motivo])).toEqual([
      ["ag3", MOTIVO_JA_RECEBEU],
      ["ag4", "presencial"],
      ["ag5", "sem link do Meet"],
      ["ag6", "não confirmada"],
    ]);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
  });

  it("busca o dia em SP e as janelas abertas do canal do consultório", async () => {
    await previaLinksDia("cli1", "2099-12-02", agora);
    expect(prisma.agendamento.findMany.mock.calls[0][0].where).toEqual({
      clinicaId: "cli1",
      inicio: { gte: sp("2099-12-02T00:00:00"), lt: sp("2099-12-03T00:00:00") },
    });
    expect(prisma.conversaWhatsapp.findMany.mock.calls[0][0].where).toEqual({
      clinicaId: "cli1",
      canalWhatsAppId: "canal1",
      janelaAbertaAte: { gt: agora },
    });
  });

  it("modelo desligado → janela fechada vira pulada", async () => {
    prisma.agendamento.findMany.mockResolvedValue([sessao()]);
    const p = await previaLinksDia("cli1", "2099-12-02", agora, {});
    expect(p.modeloAtivo).toBe(false);
    expect(p.enviar).toEqual([]);
    expect(p.pulados[0].motivo).toBe(MOTIVO_JANELA_FECHADA_MODELO_INATIVO);
  });

  it("data inválida e canal ausente → erro", async () => {
    expect((await previaLinksDia("cli1", "02/12/2099", agora)).erro).toBe("data inválida");
    prisma.canalWhatsApp.findUnique.mockResolvedValue({ ...canalRegistro, clinicaId: "outra" });
    expect((await previaLinksDia("cli1", "2099-12-02", agora)).erro).toBe("canal do consultório não encontrado");
  });
});

describe("enviarLinksDia", () => {
  it("janela aberta → texto livre pelo canal do consultório, reserva e histórico na conversa LEAD", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([conversaAberta]);
    prisma.conversaWhatsapp.findFirst.mockResolvedValue({ id: "conv1" });
    prisma.agendamento.findMany.mockResolvedValue([sessao()]);

    const r = await enviarLinksDia("cli1", "2099-12-02", agora, {});

    expect(r).toEqual({ enviados: [{ agendamentoId: "ag1", nome: "Ana Souza", via: "livre" }], falhas: [], pulados: [] });
    const texto = "Olá Ana!!! 02/12 às 14:30\n🔗 https://meet.google.com/abc-defg-hij\nSessão 3/4";
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith("5511987654321", texto, canal);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
    expect(prisma.agendamento.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.agendamento.updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: "ag1",
        linkMeetEnviadoEm: null,
        status: "AGENDADA",
        arquivada: false,
        confirmada: true,
        inicio: sp("2099-12-02T14:30:00"),
      },
      data: { linkMeetEnviadoEm: expect.any(Date) },
    });
    expect(prisma.conversaWhatsapp.findFirst.mock.calls[0][0].where).toEqual({
      clinicaId: "cli1",
      modo: "LEAD",
      canalWhatsAppId: "canal1",
      telefone: "551187654321",
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: {
        conversaId: "conv1",
        direcao: "saida",
        texto,
        tipo: "link_meet_dia",
        respondidaPorIa: false,
        wamid: "wamid.livre",
        agendamentoId: "ag1",
      },
    });
  });

  it("janela fechada + modelo ligado → link_sessao_dia com parâmetros e código do Meet no botão", async () => {
    prisma.agendamento.findMany.mockResolvedValue([sessao({ numeroSessao: null })]);

    const r = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);

    expect(r.enviados).toEqual([{ agendamentoId: "ag1", nome: "Ana Souza", via: "modelo" }]);
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith(
      "5511987654321",
      "link_sessao_dia",
      ["Ana", "02/12", "14:30", "confirmada"],
      "abc-defg-hij",
      canal
    );
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    // Sem conversa LEAD: cria com o wa_id devolvido pela Meta.
    expect(prisma.conversaWhatsapp.create).toHaveBeenCalledWith({
      data: {
        clinicaId: "cli1",
        modo: "LEAD",
        canalWhatsAppId: "canal1",
        telefone: "5511987654321",
        pacienteId: "p1",
        janelaAbertaAte: null,
        ultimaMensagemEm: expect.any(Date),
      },
      select: { id: true },
    });
    const gravada = prisma.mensagemWhatsapp.create.mock.calls[0][0].data;
    expect(gravada.tipo).toBe("link_meet_dia");
    expect(gravada.texto).toContain("Olá, Ana!!! 💜\nEsse será o link para a sua sessão no dia *02/12*, às *14:30*.");
    expect(gravada.texto).toContain("[Botão: https://meet.google.com/abc-defg-hij]");
  });

  it("janela fechada + modelo desligado → pulada, sem reserva nem envio", async () => {
    prisma.agendamento.findMany.mockResolvedValue([sessao()]);
    const r = await enviarLinksDia("cli1", "2099-12-02", agora, {});
    expect(r.pulados).toEqual([{ agendamentoId: "ag1", nome: "Ana Souza", motivo: MOTIVO_JANELA_FECHADA_MODELO_INATIVO }]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("idempotência: segundo clique encontra linkMeetEnviadoEm preenchido e não reenvia", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([conversaAberta]);
    prisma.agendamento.findMany
      .mockResolvedValueOnce([sessao()])
      .mockResolvedValueOnce([{ ...sessao(), id: "ag1", linkMeetEnviadoEm: agora }]);

    const primeiro = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);
    const segundo = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);

    expect(primeiro.enviados).toHaveLength(1);
    expect(segundo.enviados).toEqual([]);
    expect(segundo.pulados[0].motivo).toBe(MOTIVO_JA_RECEBEU);
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(1);
  });

  it("idempotência: dois cliques simultâneos → a reserva atômica perde no segundo e não envia", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([conversaAberta]);
    prisma.agendamento.findMany.mockResolvedValue([sessao()]);
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });

    const r = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);

    expect(r.enviados).toEqual([]);
    expect(r.pulados[0].motivo).toMatch(/outro envio chegou antes/);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("erro da Meta → falha com motivo, reserva desfeita, nada gravado, lote segue", async () => {
    prisma.agendamento.findMany.mockResolvedValue([sessao(), sessao({ paciente: { nome: "Bia Lima", telefone: "11 97777-0000", tipoSessao: null } })]);
    envio.enviarTemplateCorpoBotaoUrl
      .mockResolvedValueOnce({ sucesso: false, erro: "(#132001) Template name does not exist" })
      .mockResolvedValueOnce({ sucesso: true, wamid: "wamid.2" });

    const r = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);

    expect(r.falhas).toEqual([{ agendamentoId: "ag1", nome: "Ana Souza", erro: "(#132001) Template name does not exist" }]);
    expect(r.enviados).toEqual([{ agendamentoId: "ag2", nome: "Bia Lima", via: "modelo" }]);
    const reserva = prisma.agendamento.updateMany.mock.calls[0][0].data.linkMeetEnviadoEm;
    expect(prisma.agendamento.updateMany.mock.calls[1][0]).toEqual({
      where: { id: "ag1", linkMeetEnviadoEm: reserva },
      data: { linkMeetEnviadoEm: null },
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledTimes(1);
    expect(prisma.mensagemWhatsapp.create.mock.calls[0][0].data.agendamentoId).toBe("ag2");
  });

  it("exceção no envio → falha e reserva desfeita", async () => {
    prisma.agendamento.findMany.mockResolvedValue([sessao()]);
    envio.enviarTemplateCorpoBotaoUrl.mockRejectedValue(new Error("rede caiu"));

    const r = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);

    expect(r.falhas).toEqual([{ agendamentoId: "ag1", nome: "Ana Souza", erro: "rede caiu" }]);
    expect(prisma.agendamento.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.agendamento.updateMany.mock.calls[1][0].data).toEqual({ linkMeetEnviadoEm: null });
  });

  it("falha ao gravar o histórico não desfaz o envio", async () => {
    prisma.agendamento.findMany.mockResolvedValue([sessao()]);
    prisma.mensagemWhatsapp.create.mockRejectedValue(new Error("db"));
    const erroLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const r = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);

    expect(r.enviados).toHaveLength(1);
    expect(r.falhas).toEqual([]);
    expect(prisma.agendamento.updateMany).toHaveBeenCalledTimes(1);
    erroLog.mockRestore();
  });

  it("canal ausente → erro, nada enviado", async () => {
    prisma.canalWhatsApp.findUnique.mockResolvedValue(null);
    const r = await enviarLinksDia("cli1", "2099-12-02", agora, MODELO);
    expect(r.erro).toBe("canal do consultório não encontrado");
    expect(prisma.agendamento.findMany).not.toHaveBeenCalled();
  });
});
