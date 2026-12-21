import { beforeEach, describe, expect, it, vi } from "vitest";

// "digitando..." do modo LEAD: só antes de uma mensagem que vai sair. Travas
// que calam a IA depois da rajada não podem deixar "digitando" sem resposta.

const prisma = vi.hoisted(() => ({
  conversaWhatsapp: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  mensagemWhatsapp: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
}));
const envio = vi.hoisted(() => ({
  enviarDigitando: vi.fn(),
  enviarMensagemLivre: vi.fn(),
  enviarBotoes: vi.fn(),
  enviarDocumento: vi.fn(),
}));
const anthropic = vi.hoisted(() => ({ create: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma }));
// Espera, rajada e trava da conversa (§10.33) testadas em filaResposta.test.ts
// e no webhook; aqui a vez é dada na hora e ninguém escreve durante o envio.
const fila = vi.hoisted(() => ({ aguardarVezDeResponder: vi.fn(), chegouMensagemNova: vi.fn(), liberarTrava: vi.fn() }));
vi.mock("@/lib/ia/filaResposta", async (original) => ({
  ...(await original<typeof import("@/lib/ia/filaResposta")>()),
  ...fila,
}));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/ia/responderWhatsapp", () => ({ MODELO: "modelo-teste", enviarNotificacaoHumano: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: anthropic.create };
  },
}));
vi.mock("@/lib/ia/leadRegras", async (original) => ({
  ...(await original<typeof import("@/lib/ia/leadRegras")>()),
  ESPERA_RAJADA_MS: 0,
  tempoDigitacaoMs: () => 0,
}));

import { consultarHumanoRecente, responderMensagemLead } from "./responderLead";

const canal = { tipo: "LEAD" as const, canalId: "canal1", clinicaId: "cli1", phoneNumberId: "1047", accessToken: "tok" };
const params = { conversaId: "c1", mensagemId: "e1", wamidEntrada: "wamid.e1", telefone: "5511950329645", nomeContato: null, canal };

beforeEach(() => {
  vi.clearAllMocks();
  fila.aguardarVezDeResponder.mockResolvedValue({ dono: "d1" });
  fila.chegouMensagemNova.mockResolvedValue(false);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("WHATSAPP_IA_LEAD_ATIVA", "true");
  vi.stubEnv("WHATSAPP_IA_ATIVA", "");
  prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aberta", janelaAbertaAte: new Date(Date.now() + 3600_000) });
  prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "e1" });
  prisma.mensagemWhatsapp.findMany.mockResolvedValue([{ direcao: "entrada", texto: "oi", tipo: "text", respondidaPorIa: false }]);
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "w" });
});

describe("responderMensagemLead: digitando", () => {
  it("conversa passou para humano durante a rajada: nenhum \"digitando\"", async () => {
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aguardando_humano", janelaAbertaAte: new Date(Date.now() + 3600_000) });
    await responderMensagemLead(params);
    expect(envio.enviarDigitando).not.toHaveBeenCalled();
  });

  it("chegou outra mensagem (rajada): nenhum \"digitando\" para esta", async () => {
    fila.aguardarVezDeResponder.mockResolvedValue({ desistiu: "mensagem_mais_nova" });
    await responderMensagemLead(params);
    expect(envio.enviarDigitando).not.toHaveBeenCalled();
  });

  it("janela de 24h fechada: nenhum \"digitando\"", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aberta", janelaAbertaAte: new Date(Date.now() - 1000) });
    await responderMensagemLead(params);
    expect(envio.enviarDigitando).not.toHaveBeenCalled();
    expect(anthropic.create).not.toHaveBeenCalled();
  });

  it("com resposta: \"digitando\" só depois da IA, antes da mensagem", async () => {
    const ordem: string[] = [];
    envio.enviarDigitando.mockImplementation(async () => void ordem.push("digitando"));
    envio.enviarMensagemLivre.mockImplementation(async (_t: string, texto: string) => {
      ordem.push(texto);
      return { sucesso: true, wamid: "w" };
    });
    anthropic.create.mockImplementation(async () => {
      ordem.push("ia");
      return {
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({ mensagens: [{ texto: "Olá!", botoes: [] }], posicaoMidiaKit: null, passarParaHumano: null, encerrar: false }) }],
      };
    });
    await responderMensagemLead(params);
    expect(ordem[0]).toBe("ia");
    expect(ordem.slice(-2)).toEqual(["digitando", "Olá!"]);
  });
});

describe("consultarHumanoRecente com conversa de teste zerada", () => {
  it("a janela das 24h começa no reset", async () => {
    const agora = new Date("2026-12-10T22:30:00Z");
    const zeradoEm = new Date("2026-12-10T22:00:00Z");
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ zeradoEm });
    prisma.mensagemWhatsapp.findMany.mockResolvedValue([]);
    expect(await consultarHumanoRecente("c1", agora)).toBe(false);
    expect(prisma.mensagemWhatsapp.findMany.mock.calls[0][0].where.criadoEm).toEqual({ gte: zeradoEm });
  });

  it("sem reset: últimas 24h", async () => {
    const agora = new Date("2026-12-10T22:30:00Z");
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ zeradoEm: null });
    prisma.mensagemWhatsapp.findMany.mockResolvedValue([]);
    await consultarHumanoRecente("c1", agora);
    expect(prisma.mensagemWhatsapp.findMany.mock.calls[0][0].where.criadoEm).toEqual({ gte: new Date(agora.getTime() - 24 * 3600_000) });
  });

  it("histórico enviado à IA do lead começa no reset", async () => {
    const zeradoEm = new Date(Date.now() - 60_000);
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aberta", janelaAbertaAte: new Date(Date.now() + 3600_000), zeradoEm });
    anthropic.create.mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: "{}" }] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await responderMensagemLead(params);
    const consultaHistorico = prisma.mensagemWhatsapp.findMany.mock.calls.find((c) => !c[0].where.direcao);
    expect(consultaHistorico![0].where).toEqual({ conversaId: "c1", criadoEm: { gte: zeradoEm } });
  });
});
