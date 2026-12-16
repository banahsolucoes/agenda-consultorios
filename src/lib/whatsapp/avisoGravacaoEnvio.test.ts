import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  canalWhatsApp: { findUnique: vi.fn() },
  paciente: { findMany: vi.fn() },
  agendamento: { findMany: vi.fn(), updateMany: vi.fn() },
  conversaWhatsapp: { findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { create: vi.fn() },
  logAuditoria: { findFirst: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarTemplateCorpoBotaoUrl: vi.fn() }));
const auditoria = vi.hoisted(() => ({ registrarLog: vi.fn() }));
const equipe = vi.hoisted(() => ({ enviarAvisoEquipe: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/auditoria", () => auditoria);
vi.mock("@/lib/whatsapp/avisoEquipe", async (orig) => ({ ...(await orig<object>()), ...equipe }));

import { processarGravacaoMovida } from "./avisoGravacaoEnvio";

const PASTA = "1AbC_dEf-GhIjKlMnOpQ";
const registro = { id: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };
const LIGADO = { WHATSAPP_AVISO_GRAVACAO_ATIVO: "true", WHATSAPP_AVISO_GRAVACAO_SOMENTE_TESTE: "false" };
const entrada = {
  pastaId: PASTA,
  nomeArquivo: "Ana Souza (7/12) ✅ - 2026/12/15 14:00 GMT-03:00 - Recording",
  dataHoraGravacao: new Date("2026-12-15T17:50:00Z"),
};
const agora = new Date("2026-12-15T18:00:00Z");

function agendamento(extra: Record<string, unknown> = {}) {
  return {
    id: "ag1",
    inicio: new Date("2026-12-15T17:00:00Z"),
    pacienteId: "p1",
    numeroSessao: 7,
    totalPacote: 12,
    avisoGravacaoEnviadoEm: null,
    paciente: { nome: "Ana Souza", telefone: "(11) 98888-7777" },
    tipoSessao: { nome: "Online", ehAtendimentoUnico: false },
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  prisma.canalWhatsApp.findUnique.mockResolvedValue(registro);
  prisma.paciente.findMany.mockResolvedValue([
    { id: "p1", nome: "Ana Souza", pastaDriveUrl: `https://drive.google.com/open?id=${PASTA}&usp=drive_fs` },
  ]);
  prisma.agendamento.findMany.mockResolvedValue([agendamento()]);
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  prisma.conversaWhatsapp.findMany.mockResolvedValue([{ id: "conv1", telefone: "5511988887777" }]);
  prisma.logAuditoria.findFirst.mockResolvedValue(null);
  envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: true, wamid: "wamid.x", waId: "5511988887777" });
  equipe.enviarAvisoEquipe.mockResolvedValue([]);
});

describe("processarGravacaoMovida", () => {
  it("envia o modelo com botão da pasta, marca a sessão e grava no histórico como saída automática", async () => {
    const r = await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(r).toEqual({ situacao: "enviado", agendamentoId: "ag1" });
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith(
      "5511988887777",
      "aviso_gravacao_disponivel",
      ["Ana", "7/12", "15/12"],
      PASTA,
      expect.objectContaining({ tipo: "LEAD" })
    );
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith({
      where: { id: "ag1", avisoGravacaoEnviadoEm: null },
      data: { avisoGravacaoEnviadoEm: expect.any(Date) },
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ conversaId: "conv1", tipo: "aviso_gravacao", respondidaPorIa: false, agendamentoId: "ag1" }),
    });
    expect(equipe.enviarAvisoEquipe).not.toHaveBeenCalled();
  });

  it("busca a sessão pela paciente da pasta e pela janela de horário, nunca pelo nome", async () => {
    await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(prisma.paciente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clinicaId: "cli1", pastaDriveUrl: { contains: PASTA } } })
    );
    expect(prisma.agendamento.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          pacienteId: { in: ["p1"] },
          // horário do nome do arquivo (14:00 -03:00 = 17:00Z): 90 min antes a 30 min depois
          inicio: { gte: new Date("2026-12-15T15:30:00Z"), lte: new Date("2026-12-15T17:30:00Z") },
          arquivada: false,
          status: { not: "CANCELADA" },
        }),
      })
    );
  });

  it("nome sem horário legível: janela por dataHoraGravacao (3h antes a 30 min depois)", async () => {
    await processarGravacaoMovida({ ...entrada, nomeArquivo: "Ana Souza (7/12) - Recording" }, LIGADO, agora);
    expect(prisma.agendamento.findMany.mock.calls[0][0].where.inicio).toEqual({
      gte: new Date("2026-12-15T14:50:00Z"),
      lte: new Date("2026-12-15T18:20:00Z"),
    });
  });

  it("nomes reais do Meet: a gravação acha a sessão e avisa; as Anotações do Gemini da mesma sessão → ja_enviado", async () => {
    const pasta = "1AmandaPastaXyz_123";
    prisma.paciente.findMany.mockResolvedValue([{ id: "p2", nome: "Amanda Ribeiro", pastaDriveUrl: `https://drive.google.com/drive/folders/${pasta}` }]);
    // sessão 5/12 das 11:45 de SP; dataHoraGravacao = criação do arquivo, bem depois
    const sessaoAmanda = agendamento({
      id: "agA",
      pacienteId: "p2",
      inicio: new Date("2026-12-15T14:45:00Z"),
      numeroSessao: 5,
      paciente: { nome: "Amanda Ribeiro", telefone: "(11) 97777-6666" },
    });
    let marcada: Date | null = null;
    prisma.agendamento.findMany.mockImplementation(async () => [{ ...sessaoAmanda, avisoGravacaoEnviadoEm: marcada }]);
    prisma.agendamento.updateMany.mockImplementation(async ({ data }: { data: { avisoGravacaoEnviadoEm: Date | null } }) => {
      marcada = data.avisoGravacaoEnviadoEm;
      return { count: 1 };
    });
    const criadoEm = new Date("2026-12-15T15:40:00Z");

    const gravacao = await processarGravacaoMovida(
      { pastaId: pasta, nomeArquivo: "Amanda Ribeiro (5 12) ✅ - 2026 12 15 11 49 GMT-03 00 - Recording", dataHoraGravacao: criadoEm },
      LIGADO,
      agora
    );
    expect(gravacao).toEqual({ situacao: "enviado", agendamentoId: "agA" });
    expect(prisma.agendamento.findMany.mock.calls[0][0].where.inicio).toEqual({
      gte: new Date("2026-12-15T13:19:00Z"),
      lte: new Date("2026-12-15T15:19:00Z"),
    });
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith("5511977776666", "aviso_gravacao_disponivel", ["Amanda", "5/12", "15/12"], pasta, expect.anything());

    const anotacoes = await processarGravacaoMovida(
      { pastaId: pasta, nomeArquivo: "Amanda Ribeiro (5 12) ✅ - 2026 12 15 11 49 GMT-03 00 - Anotações do Gemini", dataHoraGravacao: criadoEm },
      LIGADO,
      agora
    );
    expect(anotacoes).toEqual({ situacao: "ja_enviado", agendamentoId: "agA" });
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledTimes(1);
    expect(equipe.enviarAvisoEquipe).not.toHaveBeenCalled();
  });

  it("já avisada (transcrição depois da gravação): ignora", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ avisoGravacaoEnviadoEm: new Date() })]);
    expect(await processarGravacaoMovida(entrada, LIGADO, agora)).toEqual({ situacao: "ja_enviado", agendamentoId: "ag1" });
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("corrida (as duas chamadas juntas): quem não reservou não envia", async () => {
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });
    expect((await processarGravacaoMovida(entrada, LIGADO, agora)).situacao).toBe("ja_enviado");
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("desligado (padrão): não envia, não marca, registra no log o que teria enviado (uma vez)", async () => {
    const r = await processarGravacaoMovida(entrada, {}, agora);
    expect(r).toMatchObject({ situacao: "simulado", agendamentoId: "ag1" });
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(auditoria.registrarLog).toHaveBeenCalledWith(
      "cli1",
      null,
      "WHATSAPP_AVISO_GRAVACAO_SIMULADO",
      expect.stringContaining("A gravação da sua sessão 7/12, do dia 15/12")
    );

    prisma.logAuditoria.findFirst.mockResolvedValue({ id: "log1" });
    auditoria.registrarLog.mockClear();
    await processarGravacaoMovida(entrada, {}, agora);
    expect(auditoria.registrarLog).not.toHaveBeenCalled();
  });

  it("somente teste (padrão): número fora da lista não recebe; da lista recebe", async () => {
    const env = { WHATSAPP_AVISO_GRAVACAO_ATIVO: "true", WHATSAPP_LEAD_TESTE_NUMEROS: "5511900000000" };
    expect((await processarGravacaoMovida(entrada, env, agora)).situacao).toBe("simulado");
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();

    const r = await processarGravacaoMovida(entrada, { ...env, WHATSAPP_LEAD_TESTE_NUMEROS: "5511988887777" }, agora);
    expect(r.situacao).toBe("enviado");
  });

  it("sessão avulsa: {{2}} = 'de {tipo}'", async () => {
    prisma.agendamento.findMany.mockResolvedValue([
      agendamento({ numeroSessao: null, totalPacote: null, tipoSessao: { nome: "Avaliação", ehAtendimentoUnico: true } }),
    ]);
    await processarGravacaoMovida({ ...entrada, nomeArquivo: "Ana Souza - Avaliação - Recording" }, LIGADO, agora);
    expect(envio.enviarTemplateCorpoBotaoUrl.mock.calls[0][2]).toEqual(["Ana", "de Avaliação", "15/12"]);
  });

  it("pasta sem paciente: não envia, log NAO_ENCONTRADA e avisa a equipe com o nome do arquivo", async () => {
    prisma.paciente.findMany.mockResolvedValue([
      // contains bateu, mas o id da pasta é outro (prefixo)
      { id: "p9", nome: "Outra", pastaDriveUrl: `https://drive.google.com/drive/folders/${PASTA}XYZ` },
    ]);
    const r = await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(r).toEqual({ situacao: "nao_encontrada", motivo: "pasta_sem_paciente" });
    expect(prisma.agendamento.findMany).not.toHaveBeenCalled();
    expect(auditoria.registrarLog).toHaveBeenCalledWith("cli1", null, "WHATSAPP_AVISO_GRAVACAO_NAO_ENCONTRADA", expect.stringContaining(`pasta ${PASTA}`));
    expect(equipe.enviarAvisoEquipe).toHaveBeenCalledWith(expect.stringContaining(`Arquivo: ${entrada.nomeArquivo}`), LIGADO);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("mais de uma sessão possível: não envia e avisa", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ id: "a" }), agendamento({ id: "b", inicio: new Date("2026-12-15T16:00:00Z") })]);
    const r = await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(r).toEqual({ situacao: "nao_encontrada", motivo: "mais_de_uma_sessao" });
    expect(equipe.enviarAvisoEquipe).toHaveBeenCalledTimes(1);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("número do arquivo diferente da sessão do horário: não envia", async () => {
    const r = await processarGravacaoMovida({ ...entrada, nomeArquivo: "Ana Souza (8/12) - Recording" }, LIGADO, agora);
    expect(r).toEqual({ situacao: "nao_encontrada", motivo: "nome_nao_confere" });
  });

  it("aviso à equipe no máximo uma vez a cada 6h por pasta (gravação + transcrição)", async () => {
    prisma.agendamento.findMany.mockResolvedValue([]);
    prisma.logAuditoria.findFirst.mockResolvedValue({ id: "log1" });
    await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(auditoria.registrarLog).toHaveBeenCalledTimes(1);
    expect(equipe.enviarAvisoEquipe).not.toHaveBeenCalled();
  });

  it("Meta recusa: desfaz a reserva, registra e avisa a equipe", async () => {
    envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: false, erro: "132001" });
    const r = await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(r.situacao).toBe("falha_envio");
    expect(prisma.agendamento.updateMany).toHaveBeenLastCalledWith({
      where: { id: "ag1", avisoGravacaoEnviadoEm: expect.any(Date) },
      data: { avisoGravacaoEnviadoEm: null },
    });
    expect(auditoria.registrarLog).toHaveBeenCalledWith("cli1", null, "WHATSAPP_AVISO_GRAVACAO_NAO_ENVIADO", expect.stringContaining("132001"));
    expect(equipe.enviarAvisoEquipe).toHaveBeenCalledTimes(1);
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });

  it("telefone inválido: não envia e avisa a equipe", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento({ paciente: { nome: "Ana Souza", telefone: "123" } })]);
    const r = await processarGravacaoMovida(entrada, LIGADO, agora);
    expect(r.situacao).toBe("nao_enviado");
    expect(equipe.enviarAvisoEquipe).toHaveBeenCalledTimes(1);
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });
});
