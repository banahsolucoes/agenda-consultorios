import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  canalWhatsApp: { findUnique: vi.fn() },
  agendamento: { findMany: vi.fn(), updateMany: vi.fn() },
  conversaWhatsapp: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { create: vi.fn(), findFirst: vi.fn() },
}));
const envio = vi.hoisted(() => ({
  enviarMensagemLivre: vi.fn(),
  enviarTemplateCorpo: vi.fn(),
  enviarTemplateCorpoBotaoUrl: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);

import { processarLembretes30min } from "./lembrete30minEnvio";

const agora = new Date("2026-11-26T17:00:00Z"); // 14:00 em São Paulo
const env = {
  WHATSAPP_LEMBRETE_30MIN_ATIVO: "true",
  WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE: "true",
  WHATSAPP_LEAD_TESTE_NUMEROS: "5511993944786",
};

const agendamento = (over: Record<string, unknown> = {}) => ({
  id: "ag1",
  inicio: new Date(agora.getTime() + 30 * 60 * 1000), // 14:30 SP
  status: "AGENDADA",
  confirmada: true,
  arquivada: false,
  pacienteId: "pac1",
  lembrete30EnviadoEm: null,
  linkMeet: null as string | null,
  tipoSessao: { ehOnline: true },
  paciente: { nome: "Ana Souza", telefone: "11993944786", tipoSessao: null },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.canalWhatsApp.findUnique.mockResolvedValue({
    id: "canal1",
    clinicaId: "cli1",
    phoneNumberId: "104795336055685",
    accessToken: "tok",
  });
  prisma.agendamento.findMany.mockResolvedValue([agendamento()]);
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
  prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
  prisma.conversaWhatsapp.create.mockResolvedValue({ id: "conv1" });
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "wamid.livre" });
  envio.enviarTemplateCorpo.mockResolvedValue({ sucesso: true, wamid: "wamid.tpl" });
  envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: true, wamid: "wamid.tpl.link" });
});

describe("processarLembretes30min", () => {
  it("desligado (ATIVO ausente) → não consulta o banco nem envia", async () => {
    const resumo = await processarLembretes30min(agora, {});
    expect(resumo).toMatchObject({ ativo: false, enviados: 0 });
    expect(prisma.canalWhatsApp.findUnique).not.toHaveBeenCalled();
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
  });

  it("busca só confirmados AGENDADA, com paciente, sem aviso, na janela de 20–35 min do canal do consultório", async () => {
    await processarLembretes30min(agora, env);
    expect(prisma.canalWhatsApp.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { phoneNumberId: "104795336055685" } })
    );
    const where = prisma.agendamento.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      clinicaId: "cli1",
      status: "AGENDADA",
      confirmada: true,
      arquivada: false,
      lembrete30EnviadoEm: null,
      pacienteId: { not: null },
      inicio: {
        gte: new Date(agora.getTime() + 20 * 60 * 1000),
        lte: new Date(agora.getTime() + 35 * 60 * 1000),
      },
    });
  });

  it("janela fechada → modelo pelo canal do consultório, marca e grava na conversa AGENDA do canal", async () => {
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo).toMatchObject({ enviados: 1, enviadosTemplate: 1, falhas: [] });
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(
      "5511993944786",
      "lembrete_sessao_online",
      ["Ana", "14:30"],
      expect.objectContaining({ tipo: "LEAD", canalId: "canal1", phoneNumberId: "104795336055685" })
    );
    expect(prisma.agendamento.updateMany).toHaveBeenCalledTimes(1); // só a reserva, sem desfazer
    expect(prisma.conversaWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ modo: "AGENDA", canalWhatsAppId: "canal1", telefone: "5511993944786" }),
      select: { id: true },
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tipo: "lembrete_30min", direcao: "saida", wamid: "wamid.tpl" }),
    });
  });

  it("janela aberta no canal → mensagem livre (presencial leva o link)", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ tipoSessao: { ehOnline: false } })]);
    prisma.conversaWhatsapp.findMany.mockResolvedValue([
      { telefone: "5511993944786", janelaAbertaAte: new Date(agora.getTime() + 60 * 60 * 1000) },
    ]);
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo).toMatchObject({ enviados: 1, enviadosLivre: 1 });
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
    const [telefone, texto, canal] = envio.enviarMensagemLivre.mock.calls[0];
    expect(telefone).toBe("5511993944786");
    expect(texto).toContain("https://share.google/AyYlKXu6Y0A9V4jk5");
    expect(canal).toMatchObject({ canalId: "canal1" });
  });

  it("erro da Meta → não fica marcado como enviado e o lote segue", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento(), agendamento({ id: "ag2" })]);
    envio.enviarTemplateCorpo
      .mockResolvedValueOnce({ sucesso: false, erro: "Template name does not exist" })
      .mockResolvedValueOnce({ sucesso: true, wamid: "w2" });
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo.falhas).toEqual([{ agendamentoId: "ag1", erro: "Template name does not exist" }]);
    expect(resumo.enviados).toBe(1);
    // reserva do ag1 desfeita
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith({
      where: { id: "ag1", lembrete30EnviadoEm: expect.any(Date) },
      data: { lembrete30EnviadoEm: null },
    });
  });

  it("exceção no envio também não derruba o cron e desfaz a reserva", async () => {
    envio.enviarTemplateCorpo.mockRejectedValue(new Error("boom"));
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo.falhas).toEqual([{ agendamentoId: "ag1", erro: "boom" }]);
    expect(prisma.agendamento.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { lembrete30EnviadoEm: null } })
    );
  });

  it("idempotência: reserva já tomada por outra execução → não envia", async () => {
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo.pulados).toEqual([{ agendamentoId: "ag1", motivo: "ja_enviado" }]);
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
  });

  it("somente teste → número fora da lista é pulado sem marcar", async () => {
    prisma.agendamento.findMany.mockResolvedValue([
      agendamento({ paciente: { nome: "Bia", telefone: "11988887777", tipoSessao: null } }),
    ]);
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo.pulados).toEqual([{ agendamentoId: "ag1", motivo: "somente_teste" }]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
  });

  it("modalidade indefinida (sem TipoSessao) → pulado", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ tipoSessao: null })]);
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo.pulados).toEqual([{ agendamentoId: "ag1", motivo: "modalidade_indefinida" }]);
  });

  it("canal do consultório ausente → resumo com erro, sem lançar", async () => {
    prisma.canalWhatsApp.findUnique.mockResolvedValue(null);
    const resumo = await processarLembretes30min(agora, env);
    expect(resumo.erro).toBe("canal do consultório não encontrado");
    expect(prisma.agendamento.findMany).not.toHaveBeenCalled();
  });
});

describe("link do Meet no aviso online", () => {
  const link = "https://meet.google.com/abc-defg-hij";

  it("seleciona linkMeet na query", async () => {
    await processarLembretes30min(agora, env);
    expect(prisma.agendamento.findMany.mock.calls[0][0].select).toMatchObject({ linkMeet: true });
  });

  it("janela aberta + linkMeet → texto livre com o link", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ linkMeet: link })]);
    prisma.conversaWhatsapp.findMany.mockResolvedValue([
      { telefone: "5511993944786", janelaAbertaAte: new Date(agora.getTime() + 60 * 60 * 1000) },
    ]);
    await processarLembretes30min(agora, { ...env, WHATSAPP_LEMBRETE_30MIN_MODELO_LINK: "true" });
    const texto = envio.enviarMensagemLivre.mock.calls[0][1];
    expect(texto).toContain(`🔗 *Link da sessão:* ${link}`);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("janela fechada + env ligada + link → modelo com botão e histórico com o texto completo", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ linkMeet: link })]);
    const resumo = await processarLembretes30min(agora, { ...env, WHATSAPP_LEMBRETE_30MIN_MODELO_LINK: "true" });
    expect(resumo).toMatchObject({ enviados: 1, enviadosTemplate: 1 });
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith(
      "5511993944786",
      "lembrete_sessao_online_link",
      ["Ana", "14:30"],
      "abc-defg-hij",
      expect.objectContaining({ canalId: "canal1" })
    );
    const gravada = prisma.mensagemWhatsapp.create.mock.calls[0][0].data;
    expect(gravada.texto).toContain("🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.");
    expect(gravada.wamid).toBe("wamid.tpl.link");
  });

  it("janela fechada + env desligada → modelo antigo mesmo com link", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ linkMeet: link })]);
    await processarLembretes30min(agora, env);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(
      "5511993944786",
      "lembrete_sessao_online",
      ["Ana", "14:30"],
      expect.anything()
    );
  });
});
