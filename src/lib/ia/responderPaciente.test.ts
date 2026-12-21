import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  conversaWhatsapp: { findUnique: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { findMany: vi.fn(), create: vi.fn() },
  paciente: { findUnique: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarMensagemLivre: vi.fn(), enviarDigitando: vi.fn() }));
const notificacao = vi.hoisted(() => ({ enviarNotificacaoHumano: vi.fn(), MODELO: "modelo-teste" }));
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
vi.mock("@/lib/ia/responderWhatsapp", () => notificacao);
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

import { FRASE_ENCAMINHAR } from "./pacienteRegras";
import { carregarDadosPaciente, responderMensagemPaciente } from "./responderPaciente";

const canal = { tipo: "LEAD" as const, canalId: "canal1", clinicaId: "cli1", phoneNumberId: "1047", accessToken: "tok" };
const params = { conversaId: "c1", mensagemId: "e2", wamidEntrada: "wamid.e2", telefone: "14073081482", pacienteId: "p1", canal };
const agora = Date.now();
const atras = (min: number) => new Date(agora - min * 60_000);

function historico(extra: object[] = []) {
  // findMany devolve do mais novo para o mais antigo
  return [
    { id: "e2", direcao: "entrada", texto: "qual o link da minha sessão?", tipo: "text", respondidaPorIa: false, criadoEm: atras(1) },
    ...extra,
    { id: "s1", direcao: "saida", texto: "oi", tipo: "text", respondidaPorIa: false, criadoEm: atras(60 * 48) },
    { id: "e1", direcao: "entrada", texto: "oi", tipo: "text", respondidaPorIa: false, criadoEm: atras(60 * 49) },
  ];
}

function respostaModelo(saida: object) {
  anthropic.create.mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(saida) }] });
}

beforeEach(() => {
  vi.clearAllMocks();
  fila.aguardarVezDeResponder.mockResolvedValue({ dono: "d1" });
  fila.chegouMensagemNova.mockResolvedValue(false);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("WHATSAPP_IA_PACIENTE_ATIVA", "true");
  vi.stubEnv("WHATSAPP_IA_ATIVA", "");
  prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aguardando_humano", janelaAbertaAte: new Date(agora + 3600_000) });
  prisma.mensagemWhatsapp.findMany.mockImplementation(async () => historico());
  prisma.paciente.findUnique.mockResolvedValue({
    nome: "Roseane Mendes",
    tipoSessao: { ehOnline: true },
    pacotes: [{ id: "pc1", tipo: "TRIMESTRAL", status: "ATIVO", dataInicial: atras(60 * 24 * 10), criadoEm: atras(60 * 24 * 10), validadeExtraDias: 0 }],
    agendamentos: [
      { pacoteId: "pc1", inicio: atras(60 * 24 * 7), status: "REALIZADA", arquivada: false, criadoEm: atras(1), linkMeet: null, tipoSessao: { ehOnline: true, ehAtendimentoUnico: false } },
      { pacoteId: "pc1", inicio: atras(60 * 24 * 3), status: "NAO_REALIZADA", arquivada: false, criadoEm: atras(1), linkMeet: null, tipoSessao: { ehOnline: true, ehAtendimentoUnico: false } },
      { pacoteId: "pc1", inicio: new Date(agora + 3600_000 * 26), status: "AGENDADA", arquivada: false, criadoEm: atras(1), linkMeet: "https://meet.google.com/abc", tipoSessao: { ehOnline: true, ehAtendimentoUnico: false } },
      { pacoteId: "pc1", inicio: new Date(agora + 3600_000 * 24 * 8), status: "AGENDADA", arquivada: false, criadoEm: atras(1), linkMeet: null, tipoSessao: { ehOnline: true, ehAtendimentoUnico: false } },
    ],
  });
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "wamid.s" });
});

describe("responderMensagemPaciente", () => {
  it("responde com os dados do sistema, mesmo com a conversa em aguardando_humano antigo (eco do celular)", async () => {
    respostaModelo({ mensagens: ["Aqui está o link: https://meet.google.com/abc"], passarParaHumano: null });
    await responderMensagemPaciente(params);

    const chamada = anthropic.create.mock.calls[0][0];
    expect(chamada.system).toContain("Instruções da IA — modo PACIENTE");
    expect(chamada.system).toContain("Link do Google Meet: https://meet.google.com/abc");
    expect(chamada.system).toContain("Sessões feitas: 2 de 4"); // falta (NAO_REALIZADA) conta como feita
    expect(chamada.system).toContain("Sessões que faltam: 2");
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith("14073081482", "Aqui está o link: https://meet.google.com/abc", canal);
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ direcao: "saida", respondidaPorIa: true, tipo: "livre" }),
    });
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });

  it("encaminha: frase ao paciente, aguardando_humano e aviso à equipe", async () => {
    respostaModelo({ mensagens: ["Entendi!"], passarParaHumano: { resumo: "quer remarcar a sessão de quinta" } });
    await responderMensagemPaciente(params);

    expect(envio.enviarMensagemLivre.mock.calls.map((c) => c[1])).toEqual(["Entendi!", FRASE_ENCAMINHAR]);
    expect(prisma.conversaWhatsapp.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: { estado: "aguardando_humano" } });
    const aviso = notificacao.enviarNotificacaoHumano.mock.calls[0][0] as string;
    expect(aviso).toContain("Paciente para atendimento humano");
    expect(aviso).toContain("Nome: Roseane Mendes");
    expect(aviso).toContain("Telefone: 14073081482");
    expect(aviso).toContain("quer remarcar a sessão de quinta");
  });

  it("preço na resposta: nada do texto do modelo sai, só o encaminhamento", async () => {
    respostaModelo({ mensagens: ["A renovação custa R$ 1.200"], passarParaHumano: null });
    await responderMensagemPaciente(params);
    expect(envio.enviarMensagemLivre.mock.calls.map((c) => c[1])).toEqual([FRASE_ENCAMINHAR]);
    expect(notificacao.enviarNotificacaoHumano).toHaveBeenCalled();
  });

  it("equipe escreveu nas últimas 24h: não chama a IA nem mostra \"digitando\"", async () => {
    prisma.mensagemWhatsapp.findMany.mockImplementation(async () =>
      historico([{ id: "s2", direcao: "saida", texto: "", tipo: "audio", respondidaPorIa: false, criadoEm: atras(60 * 10) }])
    );
    await responderMensagemPaciente(params);
    expect(anthropic.create).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(envio.enviarDigitando).not.toHaveBeenCalled();
  });

  it("conversa de teste zerada: equipe escreveu antes do reset → a IA responde", async () => {
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({
      estado: "aberta",
      janelaAbertaAte: new Date(agora + 3600_000),
      zeradoEm: atras(5),
    });
    prisma.mensagemWhatsapp.findMany.mockImplementation(async () =>
      historico([{ id: "s2", direcao: "saida", texto: "", tipo: "audio", respondidaPorIa: false, criadoEm: atras(60 * 10) }])
    );
    respostaModelo({ mensagens: ["Aqui está o link"], passarParaHumano: null });
    await responderMensagemPaciente(params);
    expect(anthropic.create).toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).toHaveBeenCalled();
    // o histórico enviado à IA começa no reset
    expect(anthropic.create.mock.calls[0][0].messages).toEqual([{ role: "user", content: "qual o link da minha sessão?" }]);
  });

  it("conversa zerada: equipe escreveu DEPOIS do reset → continua calada", async () => {
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aberta", janelaAbertaAte: new Date(agora + 3600_000), zeradoEm: atras(30) });
    prisma.mensagemWhatsapp.findMany.mockImplementation(async () =>
      historico([{ id: "s2", direcao: "saida", texto: "oi", tipo: "text", respondidaPorIa: false, criadoEm: atras(10) }])
    );
    await responderMensagemPaciente(params);
    expect(anthropic.create).not.toHaveBeenCalled();
  });

  it("\"digitando\" só antes de cada mensagem que sai, nunca na chegada", async () => {
    const ordem: string[] = [];
    envio.enviarDigitando.mockImplementation(async () => void ordem.push("digitando"));
    envio.enviarMensagemLivre.mockImplementation(async (_t: string, texto: string) => {
      ordem.push(texto);
      return { sucesso: true, wamid: "w" };
    });
    anthropic.create.mockImplementation(async () => {
      ordem.push("ia");
      return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ mensagens: ["um", "dois"], passarParaHumano: null }) }] };
    });
    await responderMensagemPaciente(params);
    expect(ordem).toEqual(["ia", "digitando", "um", "digitando", "dois"]);
    expect(envio.enviarDigitando).toHaveBeenCalledWith(canal, "wamid.e2");
  });

  it("IA decide não responder (lista vazia) ou trava de rajada: nenhum \"digitando\"", async () => {
    respostaModelo({ mensagens: [], passarParaHumano: null });
    await responderMensagemPaciente(params);
    fila.aguardarVezDeResponder.mockResolvedValue({ desistiu: "mensagem_mais_nova" });
    await responderMensagemPaciente({ ...params, mensagemId: "e1" });
    expect(envio.enviarDigitando).not.toHaveBeenCalled();
  });

  it("aviso de 30 min nas últimas 24h não cala a IA (mensagem automática)", async () => {
    prisma.mensagemWhatsapp.findMany.mockImplementation(async () =>
      historico([{ id: "s2", direcao: "saida", texto: "lembrete", tipo: "lembrete_30min", respondidaPorIa: false, criadoEm: atras(20) }])
    );
    respostaModelo({ mensagens: ["Aqui está o link"], passarParaHumano: null });
    await responderMensagemPaciente(params);
    expect(anthropic.create).toHaveBeenCalled();
  });

  it("encaminhamento pendente (IA encaminhou, equipe não respondeu): não responde", async () => {
    prisma.mensagemWhatsapp.findMany.mockImplementation(async () =>
      historico([{ id: "s2", direcao: "saida", texto: FRASE_ENCAMINHAR, tipo: "livre", respondidaPorIa: true, criadoEm: atras(120) }])
    );
    await responderMensagemPaciente(params);
    expect(anthropic.create).not.toHaveBeenCalled();
  });

  it("IA paciente desligada: não responde", async () => {
    vi.stubEnv("WHATSAPP_IA_PACIENTE_ATIVA", "false");
    await responderMensagemPaciente(params);
    expect(anthropic.create).not.toHaveBeenCalled();
  });

  it("lista vazia (agradecimento): não envia nem encaminha", async () => {
    respostaModelo({ mensagens: [], passarParaHumano: null });
    await responderMensagemPaciente(params);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(notificacao.enviarNotificacaoHumano).not.toHaveBeenCalled();
  });

  it("falha na Anthropic: não envia nada e não lança", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    anthropic.create.mockRejectedValue(new Error("401"));
    await expect(responderMensagemPaciente(params)).resolves.toBeUndefined();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });
});

describe("carregarDadosPaciente", () => {
  it("próxima sessão = a primeira a realizar; pacote com a contagem do Funil", async () => {
    const dados = await carregarDadosPaciente("p1", new Date(agora));
    expect(dados?.proximaSessao).toEqual({ inicio: new Date(agora + 3600_000 * 26), ehOnline: true, linkMeet: "https://meet.google.com/abc" });
    expect(dados?.pacote).toMatchObject({ tipo: "Trimestral", feitas: 2, total: 4, restantes: 2, ativo: true });
  });
});
