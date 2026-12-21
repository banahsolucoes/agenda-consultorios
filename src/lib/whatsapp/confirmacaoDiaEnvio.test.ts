import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  agendamento: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  canalWhatsApp: { findUnique: vi.fn() },
  clinica: { findUnique: vi.fn() },
  conversaWhatsapp: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  mensagemWhatsapp: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarTemplateCorpo: vi.fn(), enviarMensagemLivre: vi.fn() }));
const notificacao = vi.hoisted(() => ({ enviarNotificacaoHumano: vi.fn() }));
const humano = vi.hoisted(() => ({ consultarHumanoRecente: vi.fn() }));
const sinc = vi.hoisted(() => ({ enfileirar: vi.fn() }));
const ia = vi.hoisted(() => ({ resumirPreferenciaReagendamento: vi.fn() }));
const classificador = vi.hoisted(() => ({ classificarRespostaConfirmacao: vi.fn() }));
const linkMeet = vi.hoisted(() => ({ agendarLinkMeetAposSim: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/ia/responderWhatsapp", () => notificacao);
vi.mock("@/lib/ia/responderLead", () => humano);
vi.mock("@/lib/sincronizacao", () => sinc);
vi.mock("@/lib/ia/resumirPreferencia", () => ia);
vi.mock("@/lib/ia/classificarRespostaConfirmacao", () => classificador);
vi.mock("@/lib/whatsapp/linkMeetAutoEnvio", () => linkMeet);
vi.mock("@/lib/ia/leadRegras", async (original) => ({
  ...(await original<typeof import("@/lib/ia/leadRegras")>()),
  ESPERA_RAJADA_MS: 0,
}));

import {
  enviarConfirmacaoDia,
  planejarRespostaConfirmacaoDia,
  previaConfirmacaoDia,
} from "./confirmacaoDiaEnvio";
import { TEXTO_POLITICA_ATENDIMENTO, TEXTO_REAGENDAMENTO_FINAL, TEXTO_VALIDADE_PACOTE } from "./confirmacaoDia";

const LIGADA = { WHATSAPP_CONFIRMACAO_DIA_ATIVA: "true" };
const canalRegistro = { id: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok", ativo: true };
const canal = { tipo: "LEAD" as const, canalId: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok" };

const inicioSessao = new Date("2099-11-27T17:30:00Z"); // 14h30 em SP, longe no futuro

function agDoDia(id: string, mudanca: Record<string, unknown> = {}) {
  return {
    id,
    inicio: inicioSessao,
    status: "AGENDADA",
    confirmada: false,
    arquivada: false,
    pacienteId: "p-" + id,
    confirmacaoDiaEnviadaEm: null,
    paciente: { nome: "Ana Souza", telefone: "11987654321" },
    aluno: null,
    ...mudanca,
  };
}

function sessao(mudanca: Record<string, unknown> = {}) {
  return {
    id: "ag1",
    clinicaId: "cli1",
    inicio: inicioSessao,
    status: "AGENDADA",
    arquivada: false,
    googleEventId: null,
    confirmacaoDiaEnviadaEm: new Date("2099-11-26T12:00:00Z"),
    confirmacaoDiaResposta: null,
    paciente: { nome: "Ana Souza" },
    ...mudanca,
  };
}

const conversa = { id: "conv1", estado: "aberta", telefone: "5511987654321" };
const botao = (payload: string | null, texto = "SIM", contextoId: string | null = "wamid.modelo") => ({
  id: "m-in",
  texto,
  tipo: "button",
  payload,
  contextoId,
});
const texto = (t: string) => ({ id: "m-in", texto: t, tipo: "text", payload: null, contextoId: null });

beforeEach(() => {
  vi.clearAllMocks();
  prisma.canalWhatsApp.findUnique.mockResolvedValue(canalRegistro);
  prisma.clinica.findUnique.mockResolvedValue({ horarioLimiteConfirmacao: "17:00", googleConectado: true });
  prisma.agendamento.findMany.mockResolvedValue([]);
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  prisma.agendamento.findUnique.mockResolvedValue(sessao());
  prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
  prisma.conversaWhatsapp.create.mockResolvedValue({ id: "conv1" });
  prisma.conversaWhatsapp.updateMany.mockResolvedValue({ count: 1 });
  prisma.mensagemWhatsapp.findUnique.mockResolvedValue(null);
  prisma.mensagemWhatsapp.findFirst.mockResolvedValue(null);
  prisma.mensagemWhatsapp.findMany.mockResolvedValue([]);
  envio.enviarTemplateCorpo.mockResolvedValue({ sucesso: true, wamid: "wamid.modelo", waId: "551187654321" });
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "wamid.out" });
  humano.consultarHumanoRecente.mockResolvedValue(false);
  classificador.classificarRespostaConfirmacao.mockResolvedValue(null);
  linkMeet.agendarLinkMeetAposSim.mockResolvedValue({ acao: "nada", motivo: "trava desligada" });
});

describe("prévia", () => {
  it("separa quem recebe de quem fica de fora, com motivo", async () => {
    prisma.agendamento.findMany.mockResolvedValue([
      agDoDia("a"),
      agDoDia("b", { confirmada: true }),
      agDoDia("c", { status: "REAGENDADA" }),
      agDoDia("d", { paciente: { nome: "Bia", telefone: null } }),
      agDoDia("e", { pacienteId: null, paciente: null, aluno: { nomeCompleto: "Mentorado X" } }),
    ]);
    const previa = await previaConfirmacaoDia("cli1", "2099-11-27", {});
    expect(previa.ativa).toBe(false);
    expect(previa.avisadas).toEqual([
      { agendamentoId: "a", nome: "Ana Souza", horario: "14h30", telefone: "11987654321", motivo: null },
    ]);
    expect(previa.foraDaLista.map((l) => [l.agendamentoId, l.motivo])).toEqual([
      ["b", "já confirmada"],
      ["c", "status REAGENDADA"],
      ["d", "sem telefone"],
      ["e", "mentoria (sem paciente)"],
    ]);
    // Dia inteiro de SP: [27/11 00:00 SP, 28/11 00:00 SP)
    expect(prisma.agendamento.findMany.mock.calls[0][0].where.inicio).toEqual({
      gte: new Date("2099-11-27T03:00:00Z"),
      lt: new Date("2099-11-28T03:00:00Z"),
    });
  });

  it("data inválida", async () => {
    expect((await previaConfirmacaoDia("cli1", "2099-02-31", {})).erro).toBe("data inválida");
  });

  it("canal inativo aparece como erro na prévia", async () => {
    prisma.canalWhatsApp.findUnique.mockResolvedValue({ ...canalRegistro, ativo: false });
    expect((await previaConfirmacaoDia("cli1", "2099-11-27", LIGADA)).erro).toMatch(/inativo/);
  });
});

describe("envio", () => {
  it("trava desligada → não envia nada", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agDoDia("a")]);
    const r = await enviarConfirmacaoDia("cli1", "2099-11-27", {});
    expect(r.erro).toMatch(/desligado/);
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
  });

  it("reserva, envia o modelo com payloads e grava no histórico da conversa LEAD", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agDoDia("a"), agDoDia("b", { confirmada: true })]);
    const r = await enviarConfirmacaoDia("cli1", "2099-11-27", LIGADA);
    expect(r.enviados).toEqual([{ agendamentoId: "a", nome: "Ana Souza" }]);
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith({
      where: { id: "a", confirmacaoDiaEnviadaEm: null, confirmada: false, status: "AGENDADA", arquivada: false },
      data: { confirmacaoDiaEnviadaEm: expect.any(Date) },
    });
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledTimes(1);
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(
      "5511987654321",
      "confirmacao_sessao_dia",
      ["Ana", "27/11 (sexta-feira)", "14h30", "17h"],
      expect.objectContaining({ tipo: "LEAD", phoneNumberId: "104795336055685" }),
      ["CONFDIA:SIM:a", "CONFDIA:NAO:a"]
    );
    expect(prisma.conversaWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ telefone: "551187654321", modo: "LEAD", canalWhatsAppId: "canal1" }),
      select: { id: true },
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tipo: "confirmacao_sessao_dia",
        agendamentoId: "a",
        wamid: "wamid.modelo",
        texto: expect.stringContaining("no dia *27/11 (sexta-feira)*, às *14h30*"),
      }),
    });
  });

  it("erro da Meta → falha com motivo e reserva desfeita", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agDoDia("a")]);
    envio.enviarTemplateCorpo.mockResolvedValue({ sucesso: false, erro: "Template not found" });
    const r = await enviarConfirmacaoDia("cli1", "2099-11-27", LIGADA);
    expect(r.falhas).toEqual([{ agendamentoId: "a", nome: "Ana Souza", erro: "Template not found" }]);
    expect(prisma.agendamento.updateMany).toHaveBeenLastCalledWith({
      where: { id: "a", confirmacaoDiaEnviadaEm: expect.any(Date) },
      data: { confirmacaoDiaEnviadaEm: null },
    });
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });

  it("reserva perdida (outro envio chegou antes) → não envia", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agDoDia("a")]);
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });
    const r = await enviarConfirmacaoDia("cli1", "2099-11-27", LIGADA);
    expect(r.enviados).toEqual([]);
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
  });
});

async function rodar(novas: ReturnType<typeof botao>[], estado = "aberta") {
  const tarefa = await planejarRespostaConfirmacaoDia({
    clinicaId: "cli1",
    conversa: { ...conversa, estado },
    canal,
    novas,
  });
  if (tarefa) await tarefa();
  return tarefa;
}

describe("resposta pelo botão", () => {
  it("SIM pelo payload → confirma, ✅ no Google e 3 mensagens na ordem", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ googleEventId: "ev1" }));
    expect(await rodar([botao("CONFDIA:SIM:ag1", "SIM", null)])).not.toBeNull();
    expect(prisma.agendamento.updateMany).toHaveBeenCalledWith({
      where: {
        id: "ag1",
        confirmacaoDiaRespostaEm: null,
        confirmacaoDiaEnviadaEm: { not: null },
        status: "AGENDADA",
        inicio: inicioSessao,
      },
      data: { confirmacaoDiaRespostaEm: expect.any(Date), confirmacaoDiaResposta: "SIM", confirmada: true },
    });
    expect(sinc.enfileirar).toHaveBeenCalledWith("cli1", "CALENDAR_ATUALIZAR", { agendamentoId: "ag1" });
    expect(envio.enviarMensagemLivre.mock.calls.map((c) => c[1])).toEqual([
      "Sessão confirmada! 💜 Te esperamos no dia 27/11 (sexta-feira), às 14h30.",
      TEXTO_POLITICA_ATENDIMENTO,
      TEXTO_VALIDADE_PACOTE,
    ]);
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledTimes(3);
    expect(prisma.mensagemWhatsapp.create.mock.calls[0][0].data).toMatchObject({
      tipo: "confirmacao_dia_sim",
      respondidaPorIa: false,
      agendamentoId: "ag1",
    });
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
    // Depois das 3 mensagens, agenda o link do Meet automático.
    expect(linkMeet.agendarLinkMeetAposSim).toHaveBeenCalledWith({ agendamentoId: "ag1", conversaId: "conv1" });
  });

  it("SIM com falha no envio das mensagens → não agenda o link", async () => {
    envio.enviarMensagemLivre.mockResolvedValue({ sucesso: false, erro: "x" });
    await rodar([botao("CONFDIA:SIM:ag1", "SIM", null)]);
    expect(linkMeet.agendarLinkMeetAposSim).not.toHaveBeenCalled();
  });

  it("SIM pelo context.id (sem payload nosso) casa com o modelo enviado", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ id: "msg-modelo", tipo: "confirmacao_sessao_dia", agendamentoId: "ag1" });
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "msg-modelo" }); // é o último modelo da sessão
    await rodar([botao("SIM", "SIM", "wamid.modelo")]);
    expect(prisma.agendamento.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "ag1" } }));
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(3);
  });

  it("SIM de novo → não reenvia nada", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ confirmacaoDiaResposta: "SIM" }));
    await rodar([botao("CONFDIA:SIM:ag1")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });

  it("clique concorrente (resposta já gravada por outra execução) → nada", async () => {
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });
    await rodar([botao("CONFDIA:SIM:ag1")]);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("início mudou depois do envio → não confirma, avisa a equipe e não responde", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ confirmacaoDiaEnviadaEm: null }));
    await rodar([botao("CONFDIA:SIM:ag1")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(
      expect.stringContaining("o horário da sessão mudou depois do envio da confirmação")
    );
  });

  it("resposta a um modelo antigo (outro modelo enviado depois) → avisa", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ id: "msg-antigo", tipo: "confirmacao_sessao_dia", agendamentoId: "ag1" });
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "msg-novo" });
    await rodar([botao("CONFDIA:SIM:ag1", "SIM", "wamid.antigo")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalled();
  });

  it("agendamento de outra clínica no payload → nada", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ clinicaId: "outra" }));
    await rodar([botao("CONFDIA:SIM:ag1")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("NÃO → não confirma, 1ª fala fixa e conversa em REAGENDAMENTO", async () => {
    await rodar([botao("CONFDIA:NAO:ag1", "NÃO")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toEqual({
      confirmacaoDiaRespostaEm: expect.any(Date),
      confirmacaoDiaResposta: "NAO",
    });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith(
      "5511987654321",
      "Sem problemas, Ana! 😊 Quais dias e períodos (manhã ou tarde) ficam melhores para você? Lembrando que atendemos de segunda a quinta-feira, das 8h às 18h.",
      canal
    );
    expect(prisma.mensagemWhatsapp.create.mock.calls[0][0].data).toMatchObject({ tipo: "reagendamento_pergunta", agendamentoId: "ag1" });
    expect(prisma.conversaWhatsapp.update).toHaveBeenCalledWith({ where: { id: "conv1" }, data: { estado: "reagendamento" } });
  });

  it("NÃO com humano nas últimas 24h → avisa a equipe, sem fala automática", async () => {
    humano.consultarHumanoRecente.mockResolvedValue(true);
    await rodar([botao("CONFDIA:NAO:ag1", "NÃO")]);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("NÃO"));
  });

  it("botão que não é da confirmação → não é deste fluxo", async () => {
    expect(await rodar([botao("QUERO SABER MAIS", "QUERO SABER MAIS", null)])).toBeNull();
  });
});

describe("resposta digitada", () => {
  const modeloPendente = (agendamento: Record<string, unknown> = {}) => ({
    id: "msg-modelo",
    agendamentoId: "ag1",
    agendamento: {
      inicio: inicioSessao,
      status: "AGENDADA",
      arquivada: false,
      confirmacaoDiaEnviadaEm: new Date("2099-11-26T12:00:00Z"),
      confirmacaoDiaResposta: null,
      ...agendamento,
    },
  });

  it("'Sim!' com confirmação pendente → confirma", async () => {
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.conversaId ? modeloPendente() : { id: "msg-modelo" }
    );
    await rodar([texto("Sim!")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true, confirmacaoDiaResposta: "SIM" });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(3);
  });

  it("'não posso' → NÃO", async () => {
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.conversaId ? modeloPendente() : { id: "msg-modelo" }
    );
    await rodar([texto("não posso")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmacaoDiaResposta: "NAO" });
  });

  it("outra coisa e IA indisponível → avisa a equipe e não responde", async () => {
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.direcao === "entrada" ? { id: "m-in" } : where.conversaId ? modeloPendente() : { id: "msg-modelo" }
    );
    prisma.mensagemWhatsapp.findMany.mockResolvedValue([{ texto: "posso trocar para as 16h?" }]);
    expect(await rodar([texto("posso trocar para as 16h?")])).not.toBeNull();
    expect(classificador.classificarRespostaConfirmacao).toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("IA indisponível"));
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("posso trocar para as 16h?"));
  });

  it("sem confirmação pendente → não é deste fluxo", async () => {
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue(modeloPendente({ confirmacaoDiaResposta: "SIM" }));
    expect(await rodar([texto("sim")])).toBeNull();
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue(null);
    expect(await rodar([texto("sim")])).toBeNull();
  });

  it("horário mudou: 'sim' digitado → avisa; outra coisa → fluxo normal", async () => {
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue(modeloPendente({ confirmacaoDiaEnviadaEm: null }));
    expect(await rodar([texto("oi, tudo bem?")])).toBeNull();
    expect(await rodar([texto("sim")])).not.toBeNull();
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("o horário da sessão mudou"));
  });
});

describe("modo REAGENDAMENTO", () => {
  beforeEach(() => {
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "reagendamento" });
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.direcao === "entrada"
        ? { id: "m-in" }
        : { criadoEm: new Date("2099-11-26T12:00:00Z"), agendamentoId: "ag1" }
    );
    prisma.mensagemWhatsapp.findMany.mockResolvedValue([{ texto: "segunda ou quarta à tarde" }]);
  });

  it("preferência → fala final fixa, aguardando_humano e aviso com sessão e preferência", async () => {
    ia.resumirPreferenciaReagendamento.mockResolvedValue("segunda ou quarta à tarde");
    await rodar([texto("segunda ou quarta à tarde")], "reagendamento");
    expect(prisma.conversaWhatsapp.updateMany).toHaveBeenCalledWith({
      where: { id: "conv1", estado: "reagendamento" },
      data: { estado: "aguardando_humano" },
    });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith("5511987654321", TEXTO_REAGENDAMENTO_FINAL, canal);
    const aviso = notificacao.enviarNotificacaoHumano.mock.calls[0][0] as string;
    expect(aviso).toContain("Nome: Ana Souza");
    expect(aviso).toContain("Sessão: 27/11 (sexta-feira), às 14h30");
    expect(aviso).toContain("Preferência: segunda ou quarta à tarde");
  });

  it("sem preferência → não responde, passa para a equipe", async () => {
    ia.resumirPreferenciaReagendamento.mockResolvedValue(null);
    await rodar([texto("vou ver e te falo")], "reagendamento");
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("não identificada"));
  });

  it("humano nas últimas 24h → nada", async () => {
    humano.consultarHumanoRecente.mockResolvedValue(true);
    await rodar([texto("terça")], "reagendamento");
    expect(prisma.conversaWhatsapp.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });

  it("outra execução já passou para humano → nada", async () => {
    ia.resumirPreferenciaReagendamento.mockResolvedValue("terça");
    prisma.conversaWhatsapp.updateMany.mockResolvedValue({ count: 0 });
    await rodar([texto("terça")], "reagendamento");
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });
});

describe("resposta digitada interpretada pela IA (mockada)", () => {
  // Sessão do caso real: 02/12 (quarta) às 16h15 em SP.
  const inicio1615 = new Date("2099-12-02T19:15:00Z");
  const textoModelo = "Oiê, Ana! … dia *02/12 (quarta-feira)*, às *16h15*.";
  const enviadoEm = new Date("2099-12-01T12:00:00Z");
  const modeloEnviado = {
    id: "msg-modelo",
    agendamentoId: "ag1",
    agendamento: {
      inicio: inicio1615,
      status: "AGENDADA",
      arquivada: false,
      confirmacaoDiaEnviadaEm: enviadoEm,
      confirmacaoDiaResposta: null,
    },
  };

  function prepararConversa(mensagens: string[], ultimaEntradaId = "m-in") {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ inicio: inicio1615 }));
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.direcao === "entrada" ? { id: ultimaEntradaId } : where.conversaId ? modeloEnviado : { id: "msg-modelo" }
    );
    prisma.mensagemWhatsapp.findUnique.mockImplementation(async ({ where }) =>
      where.id === "msg-modelo" ? { texto: textoModelo, criadoEm: enviadoEm } : null
    );
    prisma.mensagemWhatsapp.findMany.mockResolvedValue(mensagens.map((t) => ({ texto: t })));
  }
  const iaDiz = (intencao: "SIM" | "NAO" | "OUTRO", confianca: "alta" | "baixa" = "alta") =>
    classificador.classificarRespostaConfirmacao.mockResolvedValue({ intencao, confianca });

  it("caso real: 'Olá bom dia Tudo bem?? Pode ser sim dia 2 às 16:15' → SIM (mesmo fluxo do botão)", async () => {
    const msg = "Olá bom dia Tudo bem?? Pode ser sim dia 2 às 16:15";
    prepararConversa([msg]);
    iaDiz("SIM");
    await rodar([texto(msg)]);
    expect(classificador.classificarRespostaConfirmacao).toHaveBeenCalledWith({
      textoModelo,
      data: "02/12 (quarta-feira)",
      hora: "16h15",
      mensagens: [msg],
    });
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true, confirmacaoDiaResposta: "SIM" });
    expect(envio.enviarMensagemLivre.mock.calls[0][1]).toBe("Sessão confirmada! 💜 Te esperamos no dia 02/12 (quarta-feira), às 16h15.");
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(3);
    expect(linkMeet.agendarLinkMeetAposSim).toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });

  it("'confirmadíssimo, obrigada!' → SIM", async () => {
    prepararConversa(["confirmadíssimo, obrigada!"]);
    iaDiz("SIM");
    await rodar([texto("confirmadíssimo, obrigada!")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(3);
  });

  it("'não vou conseguir, posso trocar pra quinta?' → NÃO (modo reagendamento)", async () => {
    prepararConversa(["não vou conseguir, posso trocar pra quinta?"]);
    iaDiz("NAO");
    await rodar([texto("não vou conseguir, posso trocar pra quinta?")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toEqual({
      confirmacaoDiaRespostaEm: expect.any(Date),
      confirmacaoDiaResposta: "NAO",
    });
    expect(prisma.conversaWhatsapp.update).toHaveBeenCalledWith({ where: { id: "conv1" }, data: { estado: "reagendamento" } });
  });

  it("'qual o endereço mesmo?' → OUTRO → só avisa a equipe", async () => {
    prepararConversa(["qual o endereço mesmo?"]);
    iaDiz("OUTRO");
    await rodar([texto("qual o endereço mesmo?")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("IA: outro assunto"));
  });

  it("'sim, mas pode ser às 17h?' → OUTRO → só avisa a equipe", async () => {
    prepararConversa(["sim, mas pode ser às 17h?"]);
    iaDiz("OUTRO");
    await rodar([texto("sim, mas pode ser às 17h?")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalled();
  });

  it("IA erra e diz SIM para 'sim, mas pode ser às 17h?' → trava de horário segura e avisa a equipe", async () => {
    prepararConversa(["sim, mas pode ser às 17h?"]);
    iaDiz("SIM");
    await rodar([texto("sim, mas pode ser às 17h?")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("data ou horário diferente"));
  });

  it("confiança baixa → só avisa a equipe", async () => {
    prepararConversa(["acho que dá sim"]);
    iaDiz("SIM", "baixa");
    await rodar([texto("acho que dá sim")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("confiança baixa"));
  });

  it("rajada: só a última mensagem classifica, com todas as mensagens desde o modelo", async () => {
    const rajada = ["Olá bom dia", "Tudo bem??", "Pode ser sim dia 2 às 16:15"];
    prepararConversa(rajada, "m-outra");
    iaDiz("SIM");
    await rodar([texto("Olá bom dia")]); // não é a última entrada → nada
    expect(classificador.classificarRespostaConfirmacao).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();

    prepararConversa(rajada, "m-in");
    await rodar([texto("Pode ser sim dia 2 às 16:15")]);
    expect(classificador.classificarRespostaConfirmacao.mock.calls[0][0].mensagens).toEqual(rajada);
    expect(prisma.mensagemWhatsapp.findMany.mock.calls[0][0].where).toMatchObject({
      conversaId: "conv1",
      direcao: "entrada",
      criadoEm: { gt: enviadoEm },
    });
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true });
  });

  it("respondida pelo botão durante a espera → nada", async () => {
    prepararConversa(["pode ser sim, obrigada"]);
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ inicio: inicio1615, confirmacaoDiaResposta: "SIM" }));
    iaDiz("SIM");
    await rodar([texto("pode ser sim, obrigada")]);
    expect(classificador.classificarRespostaConfirmacao).not.toHaveBeenCalled();
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
  });

  it("WHATSAPP_IA_ATIVA=false → não chama a IA, só avisa", async () => {
    vi.stubEnv("WHATSAPP_IA_ATIVA", "false");
    try {
      prepararConversa(["pode ser sim, obrigada"]);
      await rodar([texto("pode ser sim, obrigada")]);
      expect(classificador.classificarRespostaConfirmacao).not.toHaveBeenCalled();
      expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("IA desligada"));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sessão não está mais AGENDADA → não chama a IA, avisa como antes", async () => {
    prepararConversa(["pode ser sim, obrigada"]);
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.conversaId
        ? { ...modeloEnviado, agendamento: { ...modeloEnviado.agendamento, status: "REAGENDADA" } }
        : { id: "msg-modelo" }
    );
    await rodar([texto("pode ser sim, obrigada")]);
    expect(classificador.classificarRespostaConfirmacao).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalledWith(expect.stringContaining("resposta digitada não reconhecida"));
  });

  it("modelo antigo (horário mudou e houve novo envio) → não chama a IA", async () => {
    prepararConversa(["pode ser sim, obrigada"]);
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.conversaId ? modeloEnviado : { id: "msg-modelo-novo" }
    );
    await rodar([texto("pode ser sim, obrigada")]);
    expect(classificador.classificarRespostaConfirmacao).not.toHaveBeenCalled();
  });
});

describe("resposta à confirmação individual (mensagem interativa do cartão)", () => {
  const interativo = (payload: string | null, t: string, contextoId: string | null = "wamid.individual") => ({
    id: "m-in",
    texto: t,
    tipo: "interactive",
    payload,
    contextoId,
  });
  const TIPOS = { in: ["confirmacao_sessao_dia", "confirmacao_sessao_individual"] };
  const individualPendente = {
    id: "msg-individual",
    agendamentoId: "ag1",
    agendamento: {
      inicio: inicioSessao,
      status: "AGENDADA",
      arquivada: false,
      confirmacaoDiaEnviadaEm: new Date("2099-11-26T12:00:00Z"),
      confirmacaoDiaResposta: null,
    },
  };

  it("botão 'SIM, confirmo' (id CONFDIA:SIM) → mesmo fluxo do modelo: confirma, 3 mensagens e link do Meet", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ id: "msg-individual", tipo: "confirmacao_sessao_individual", agendamentoId: "ag1" });
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "msg-individual" });
    expect(await rodar([interativo("CONFDIA:SIM:ag1", "SIM, confirmo")])).not.toBeNull();
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true, confirmacaoDiaResposta: "SIM" });
    expect(envio.enviarMensagemLivre).toHaveBeenCalledTimes(3);
    expect(linkMeet.agendarLinkMeetAposSim).toHaveBeenCalled();
    // "Último pedido" considera o modelo do lote e a mensagem individual.
    expect(prisma.mensagemWhatsapp.findFirst.mock.calls[0][0].where).toEqual({ agendamentoId: "ag1", tipo: TIPOS });
  });

  it("botão 'Preciso remarcar' (id CONFDIA:NAO) → modo REAGENDAMENTO", async () => {
    await rodar([interativo("CONFDIA:NAO:ag1", "Preciso remarcar")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toEqual({
      confirmacaoDiaRespostaEm: expect.any(Date),
      confirmacaoDiaResposta: "NAO",
    });
    expect(prisma.conversaWhatsapp.update).toHaveBeenCalledWith({ where: { id: "conv1" }, data: { estado: "reagendamento" } });
  });

  it("clique sem id nosso casa pelo context.id da mensagem individual", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ id: "msg-individual", tipo: "confirmacao_sessao_individual", agendamentoId: "ag1" });
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "msg-individual" });
    await rodar([interativo(null, "SIM")]);
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmacaoDiaResposta: "SIM" });
  });

  it("reenvio: clique na mensagem anterior → não confirma, avisa a equipe", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ id: "msg-individual-1", tipo: "confirmacao_sessao_individual", agendamentoId: "ag1" });
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "msg-individual-2" });
    await rodar([interativo("CONFDIA:SIM:ag1", "SIM, confirmo", "wamid.individual-1")]);
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalled();
  });

  it("resposta digitada 'Sim!' casa com a mensagem individual pendente da conversa", async () => {
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.conversaId ? individualPendente : { id: "msg-individual" }
    );
    await rodar([texto("Sim!")]);
    expect(prisma.mensagemWhatsapp.findFirst.mock.calls[0][0].where).toMatchObject({ conversaId: "conv1", tipo: TIPOS });
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true, confirmacaoDiaResposta: "SIM" });
  });

  it("resposta digitada fora da lista → classificador da IA, como no modelo", async () => {
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async ({ where }) =>
      where.direcao === "entrada" ? { id: "m-in" } : where.conversaId ? individualPendente : { id: "msg-individual" }
    );
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ texto: "Oiê, Ana!", criadoEm: new Date("2099-11-26T12:00:00Z") });
    prisma.mensagemWhatsapp.findMany.mockResolvedValue([{ texto: "confirmadíssimo, obrigada!" }]);
    classificador.classificarRespostaConfirmacao.mockResolvedValue({ intencao: "SIM", confianca: "alta" });
    await rodar([texto("confirmadíssimo, obrigada!")]);
    expect(classificador.classificarRespostaConfirmacao).toHaveBeenCalled();
    expect(prisma.agendamento.updateMany.mock.calls[0][0].data).toMatchObject({ confirmada: true });
  });
});

describe("enviarConfirmacaoDia: modelo v2 com prazo calculado", () => {
  beforeEach(() => {
    prisma.agendamento.findMany.mockResolvedValue([agDoDia("a")]);
  });

  it("flag ligada: confirmacao_sessao_dia_v2 com {{4}} = prazo do momento do envio", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2099-11-26T21:28:00Z")); // 26/11, 18h28 em SP → amanhã às 17h
    try {
      await enviarConfirmacaoDia("cli1", "2099-11-27", { ...LIGADA, WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO: "true" });
    } finally {
      vi.useRealTimers();
    }
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(
      "5511987654321",
      "confirmacao_sessao_dia_v2",
      ["Ana", "27/11 (sexta-feira)", "14h30", "amanhã (27/11), às 12h30"], // sessão 14h30 < 17h → 2h antes
      expect.anything(),
      ["CONFDIA:SIM:a", "CONFDIA:NAO:a"]
    );
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tipo: "confirmacao_sessao_dia",
        texto: expect.stringContaining("se não houver confirmação até *amanhã (27/11), às 12h30*, o horário será liberado para outro paciente."),
      }),
    });
  });

  it("flag desligada (padrão): modelo antigo, {{4}} = 17h", async () => {
    await enviarConfirmacaoDia("cli1", "2099-11-27", LIGADA);
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(
      "5511987654321",
      "confirmacao_sessao_dia",
      ["Ana", "27/11 (sexta-feira)", "14h30", "17h"],
      expect.anything(),
      ["CONFDIA:SIM:a", "CONFDIA:NAO:a"]
    );
  });
});
