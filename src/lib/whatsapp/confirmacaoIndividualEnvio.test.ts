import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  agendamento: { findUnique: vi.fn(), updateMany: vi.fn() },
  canalWhatsApp: { findUnique: vi.fn() },
  conversaWhatsapp: { findMany: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { create: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarBotoes: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);

import {
  enviarConfirmacaoIndividual,
  escolherConversaJanelaAberta,
  estadoConfirmacaoIndividualSessao,
} from "./confirmacaoIndividualEnvio";
import { TEXTO_JANELA_FECHADA } from "./confirmacaoDia";

const LIGADA = { WHATSAPP_CONFIRMACAO_DIA_ATIVA: "true" };
const agora = new Date("2099-11-26T15:00:00Z");
const depois = (min: number) => new Date(agora.getTime() + min * 60000);
const inicioSessao = new Date("2099-11-27T17:30:00Z"); // sexta 27/11 14h30 em SP
const canalRegistro = { id: "canal1", clinicaId: "cli1", phoneNumberId: "104795336055685", accessToken: "tok", ativo: true };

function sessao(mudanca: Record<string, unknown> = {}) {
  return {
    id: "ag1",
    clinicaId: "cli1",
    inicio: inicioSessao,
    status: "AGENDADA",
    confirmada: false,
    arquivada: false,
    pacienteId: "p1",
    confirmacaoDiaEnviadaEm: null,
    confirmacaoDiaResposta: null,
    paciente: { id: "p1", nome: "Ana Souza", telefone: "(11) 98765-4321" },
    ...mudanca,
  };
}

// wa_id da Meta sem o 9º dígito, janela aberta por mais 2h.
const conversaAberta = { id: "conv1", telefone: "551187654321", pacienteId: null, janelaAbertaAte: depois(120) };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.agendamento.findUnique.mockResolvedValue(sessao());
  prisma.agendamento.updateMany.mockResolvedValue({ count: 1 });
  prisma.canalWhatsApp.findUnique.mockResolvedValue(canalRegistro);
  prisma.conversaWhatsapp.findMany.mockResolvedValue([conversaAberta]);
  prisma.conversaWhatsapp.update.mockResolvedValue({});
  prisma.mensagemWhatsapp.create.mockResolvedValue({});
  envio.enviarBotoes.mockResolvedValue({ sucesso: true, wamid: "wamid.individual", waId: "551187654321" });
});

describe("conversa do paciente com janela aberta", () => {
  const paciente = { id: "p1", telefone: "(11) 98765-4321" };

  it("casa pela chave do Funil (wa_id sem o 9º dígito) ou pelo pacienteId", () => {
    expect(escolherConversaJanelaAberta([conversaAberta], paciente, agora)?.id).toBe("conv1");
    const pelaFicha = { id: "conv2", telefone: "5521999990000", pacienteId: "p1", janelaAbertaAte: depois(30) };
    expect(escolherConversaJanelaAberta([pelaFicha], paciente, agora)?.id).toBe("conv2");
  });

  it("outro número, janela vencida ou sem janela → null", () => {
    expect(
      escolherConversaJanelaAberta([{ id: "x", telefone: "5511912345678", pacienteId: "p9", janelaAbertaAte: depois(60) }], paciente, agora)
    ).toBeNull();
    expect(escolherConversaJanelaAberta([{ ...conversaAberta, janelaAbertaAte: depois(-1) }], paciente, agora)).toBeNull();
    expect(escolherConversaJanelaAberta([{ ...conversaAberta, janelaAbertaAte: null }], paciente, agora)).toBeNull();
  });

  it("mais de uma → a de janela mais longa", () => {
    const curta = { ...conversaAberta, id: "curta", janelaAbertaAte: depois(10) };
    expect(escolherConversaJanelaAberta([curta, conversaAberta], paciente, agora)?.id).toBe("conv1");
  });
});

describe("estado para o popup", () => {
  it("elegível com janela aberta → pergunta e envio liberado", async () => {
    const r = await estadoConfirmacaoIndividualSessao("cli1", "ag1", LIGADA, agora);
    expect(r).toEqual({
      encontrada: true,
      pergunta: "Enviar confirmação pelo WhatsApp do consultório para Ana Souza — sexta-feira 27/11 às 14:30?",
      estado: { estado: "elegivel" },
      janelaAberta: true,
      avisoJanela: null,
    });
    expect(prisma.conversaWhatsapp.findMany).toHaveBeenCalledWith({
      where: { clinicaId: "cli1", canalWhatsAppId: "canal1", modo: "LEAD", janelaAbertaAte: { gt: agora } },
      select: { id: true, telefone: true, pacienteId: true, janelaAbertaAte: true },
    });
  });

  it("janela fechada → avisa no popup", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
    const r = await estadoConfirmacaoIndividualSessao("cli1", "ag1", LIGADA, agora);
    expect(r).toMatchObject({ janelaAberta: false, avisoJanela: TEXTO_JANELA_FECHADA });
  });

  it("não elegível → motivo, sem consultar a janela", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ paciente: { id: "p1", nome: "Ana", telefone: null } }));
    const r = await estadoConfirmacaoIndividualSessao("cli1", "ag1", LIGADA, agora);
    expect(r).toMatchObject({ estado: { estado: "inelegivel", motivo: "paciente sem telefone" }, avisoJanela: null });
    expect(prisma.conversaWhatsapp.findMany).not.toHaveBeenCalled();
  });

  it("trava desligada e canal inativo → não elegível", async () => {
    expect(await estadoConfirmacaoIndividualSessao("cli1", "ag1", {}, agora)).toMatchObject({ estado: { estado: "inelegivel" } });
    prisma.canalWhatsApp.findUnique.mockResolvedValue({ ...canalRegistro, ativo: false });
    expect(await estadoConfirmacaoIndividualSessao("cli1", "ag1", LIGADA, agora)).toMatchObject({
      estado: { estado: "inelegivel", motivo: "canal do consultório inativo" },
    });
  });

  it("já confirmada", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ confirmada: true }));
    expect(await estadoConfirmacaoIndividualSessao("cli1", "ag1", LIGADA, agora)).toMatchObject({ estado: { estado: "confirmada" } });
  });

  it("sessão de outra clínica → não encontrada", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ clinicaId: "outra" }));
    expect(await estadoConfirmacaoIndividualSessao("cli1", "ag1", LIGADA, agora)).toEqual({ encontrada: false });
  });
});

describe("envio", () => {
  it("reserva, envia a mensagem interativa com os ids CONFDIA e grava na conversa da janela", async () => {
    const r = await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora);
    expect(r).toMatchObject({ ok: true, nome: "Ana Souza" });
    expect(prisma.agendamento.updateMany.mock.calls[0][0]).toEqual({
      where: {
        id: "ag1",
        confirmacaoDiaEnviadaEm: null,
        confirmacaoDiaResposta: null,
        confirmada: false,
        status: "AGENDADA",
        arquivada: false,
        inicio: inicioSessao,
      },
      data: { confirmacaoDiaEnviadaEm: expect.any(Date) },
    });
    const texto =
      "Oiê, Ana! 🌸\nPara deixarmos tudo certinho, podemos confirmar a sua sessão com a Dra. Pâmela Rachid no dia *27/11 (sexta-feira)*, às *14h30*? 🗓";
    expect(envio.enviarBotoes).toHaveBeenCalledWith(
      "551187654321", // o telefone da conversa (wa_id), mesma chave do webhook
      texto,
      ["SIM, confirmo", "Preciso remarcar"],
      expect.objectContaining({ tipo: "LEAD", canalId: "canal1" }),
      ["CONFDIA:SIM:ag1", "CONFDIA:NAO:ag1"]
    );
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: {
        conversaId: "conv1",
        direcao: "saida",
        texto,
        tipo: "confirmacao_sessao_individual",
        respondidaPorIa: false,
        wamid: "wamid.individual",
        agendamentoId: "ag1",
      },
    });
    // Nada de desfazer reserva.
    expect(prisma.agendamento.updateMany).toHaveBeenCalledTimes(1);
  });

  it("janela fechada (ou sem conversa no canal) → não envia nem reserva", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora)).toEqual({
      ok: false,
      erro: TEXTO_JANELA_FECHADA,
    });
    expect(prisma.agendamento.updateMany).not.toHaveBeenCalled();
    expect(envio.enviarBotoes).not.toHaveBeenCalled();
  });

  it("não elegível ou já confirmada → não envia", async () => {
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ inicio: depois(-5) }));
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora)).toEqual({
      ok: false,
      erro: "Não dá para enviar: a sessão já começou.",
    });
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ confirmada: true }));
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora)).toEqual({
      ok: false,
      erro: "Já confirmada.",
    });
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, {}, agora)).toMatchObject({ ok: false });
    expect(envio.enviarBotoes).not.toHaveBeenCalled();
  });

  it("já enviada: sem 'reenviar' recusa; com 'reenviar' reserva sobre o envio anterior", async () => {
    const anterior = new Date("2099-11-26T12:00:00Z");
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ confirmacaoDiaEnviadaEm: anterior }));
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora)).toMatchObject({ ok: false });
    expect(envio.enviarBotoes).not.toHaveBeenCalled();

    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: true }, LIGADA, agora)).toMatchObject({ ok: true });
    expect(prisma.agendamento.updateMany.mock.calls[0][0].where).toMatchObject({ confirmacaoDiaEnviadaEm: anterior, confirmacaoDiaResposta: null });
    expect(envio.enviarBotoes).toHaveBeenCalledTimes(1);
  });

  it("reserva perdida (outro clique, resposta ou mudança de horário) → não envia", async () => {
    prisma.agendamento.updateMany.mockResolvedValue({ count: 0 });
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora)).toMatchObject({ ok: false });
    expect(envio.enviarBotoes).not.toHaveBeenCalled();
  });

  it("erro da Meta → erro traduzido e reserva desfeita para o valor anterior", async () => {
    const anterior = new Date("2099-11-26T12:00:00Z");
    prisma.agendamento.findUnique.mockResolvedValue(sessao({ confirmacaoDiaEnviadaEm: anterior }));
    envio.enviarBotoes.mockResolvedValue({ sucesso: false, erro: "Re-engagement message" });
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: true }, LIGADA, agora)).toEqual({
      ok: false,
      erro: TEXTO_JANELA_FECHADA,
    });
    expect(prisma.agendamento.updateMany.mock.calls[1][0]).toEqual({
      where: { id: "ag1", confirmacaoDiaEnviadaEm: expect.any(Date) },
      data: { confirmacaoDiaEnviadaEm: anterior },
    });
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
  });

  it("enviada, mas falha ao gravar no histórico → continua ok (o botão casa pelo id)", async () => {
    prisma.mensagemWhatsapp.create.mockRejectedValue(new Error("db"));
    expect(await enviarConfirmacaoIndividual("cli1", "ag1", { reenviar: false }, LIGADA, agora)).toMatchObject({ ok: true });
    expect(prisma.agendamento.updateMany).toHaveBeenCalledTimes(1);
  });
});
