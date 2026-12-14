import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  conversaWhatsapp: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), create: vi.fn() },
  mensagemWhatsapp: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  agendamento: { findMany: vi.fn(), findUnique: vi.fn() },
  paciente: { findMany: vi.fn(), findFirst: vi.fn() },
  logAuditoria: { findFirst: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarMensagemLivre: vi.fn(), enviarTemplateCorpo: vi.fn(), enviarTemplateCorpoBotaoUrl: vi.fn() }));
const auditoria = vi.hoisted(() => ({ registrarLog: vi.fn() }));
const anthropic = vi.hoisted(() => ({ create: vi.fn() }));
const aviso = vi.hoisted(() => ({ enviarAvisoEquipe: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/auditoria", () => auditoria);
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/ia/responderWhatsapp", () => ({ MODELO: "modelo-teste" }));
vi.mock("@/lib/whatsapp/avisoEquipe", async (original) => ({ ...(await original<object>()), ...aviso }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: anthropic.create };
  },
}));

import { processarComandoEquipe } from "./comandoEquipe";

const canal = { tipo: "LEAD" as const, canalId: "canal1", clinicaId: "cli1", phoneNumberId: "1047", accessToken: "tok" };
const params = { clinicaId: "cli1", conversaId: "eq1", mensagemId: "m1", telefoneEquipe: "5511999041127", canal };
const PACIENTE = "5511988887777";
const JUBA = "5511974947233";

let agora: number;
function agendamento(id: string, nome: string, inicioMin: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    inicio: new Date(agora + inicioMin * 60_000),
    duracaoMin: 45,
    linkMeet: "https://meet.google.com/abc-defg-hij",
    tipoSessao: { ehOnline: true },
    paciente: { nome, telefone: PACIENTE, tipoSessao: null },
    ...extra,
  };
}
function ia(saida: object) {
  anthropic.create.mockResolvedValue({ content: [{ type: "text", text: JSON.stringify(saida) }] });
}
const textosEnviados = () => envio.enviarMensagemLivre.mock.calls.map((c) => [c[0], c[1]]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  agora = Date.now();
  vi.stubEnv("WHATSAPP_AVISO_SALA_MODELO_ATIVO", "");
  vi.stubEnv("WHATSAPP_AVISO_SALA_V2_ATIVO", "");
  vi.stubEnv("WHATSAPP_NUMERO_PAMELA", "5511999041127");
  prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aberta" });
  prisma.mensagemWhatsapp.findFirst.mockImplementation(async (args: { where: { direcao?: string } }) =>
    args.where.direcao === "entrada" ? { id: "m1", texto: "avise a paciente que estou na sala", tipo: "text" } : null
  );
  prisma.mensagemWhatsapp.findMany.mockResolvedValue([{ direcao: "entrada", texto: "avise a paciente que estou na sala", tipo: "text" }]);
  prisma.logAuditoria.findFirst.mockResolvedValue(null);
  prisma.agendamento.findMany.mockResolvedValue([]);
  prisma.paciente.findMany.mockResolvedValue([]);
  prisma.paciente.findFirst.mockResolvedValue(null);
  aviso.enviarAvisoEquipe.mockResolvedValue([]);
  prisma.conversaWhatsapp.findMany.mockResolvedValue([
    { id: "cp", telefone: PACIENTE, janelaAbertaAte: new Date(agora + 3600_000), modo: "LEAD" },
  ]);
  prisma.conversaWhatsapp.findFirst.mockResolvedValue({ id: "cp" });
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "w1" });
  envio.enviarTemplateCorpoBotaoUrl.mockResolvedValue({ sucesso: true, wamid: "w2" });
});

describe("processarComandoEquipe", () => {
  it("avisa a única paciente em sessão agora, grava no histórico e no log, e responde à Pâmela", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
    await processarComandoEquipe(params);

    expect(textosEnviados()).toEqual([
      [PACIENTE, "Olá, Ana! A Dra. já está na sala te esperando 😊\n\nLink da sessão: https://meet.google.com/abc-defg-hij"],
      ["5511999041127", "Avisei Ana Souza ✅"],
    ]);
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ conversaId: "cp", tipo: "aviso_sala", agendamentoId: "a1", direcao: "saida" }),
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ conversaId: "eq1", tipo: "comando_equipe", texto: "Avisei Ana Souza ✅" }),
    });
    expect(auditoria.registrarLog).toHaveBeenCalledWith("cli1", null, "WHATSAPP_AVISO_SALA", expect.stringContaining("Ana Souza"));
  });

  it("duas sessões agora: pergunta à Pâmela, grava os candidatos e não envia à paciente", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", -10), agendamento("b1", "Bia Lima", 10)]);
    ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
    await processarComandoEquipe(params);

    expect(textosEnviados()).toHaveLength(1);
    expect(textosEnviados()[0][0]).toBe("5511999041127");
    expect(textosEnviados()[0][1]).toContain("Qual paciente devo avisar?");
    expect(prisma.conversaWhatsapp.update).toHaveBeenCalledWith({ where: { id: "eq1" }, data: { estado: "comando_pendente" } });
    const log = auditoria.registrarLog.mock.calls.find((c) => c[2] === "WHATSAPP_COMANDO_PERGUNTA");
    expect(JSON.parse(log![3])).toMatchObject({ conversaId: "eq1", candidatos: ["a1", "b1"] });
  });

  it("resposta à pergunta com o número: avisa a escolhida", async () => {
    prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "comando_pendente" });
    prisma.logAuditoria.findFirst.mockResolvedValue({
      criadoEm: new Date(agora - 60_000),
      detalhe: JSON.stringify({ conversaId: "eq1", candidatos: ["a1", "b1"] }),
    });
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", -10), agendamento("b1", "Bia Lima", 10)]);
    ia({ acao: "ESCOLHER_PACIENTE", paciente: null, opcao: 2 });
    await processarComandoEquipe(params);

    expect(anthropic.create.mock.calls[0][0].system).toContain("Pergunta pendente: sim");
    expect(textosEnviados().map((t) => t[1])).toEqual([
      expect.stringContaining("Olá, Bia!"),
      "Avisei Bia Lima ✅",
    ]);
  });

  it("texto que não é comando (conversa normal): não responde nada, só registra no log", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    ia({ acao: "NAO_ENTENDI", paciente: null, opcao: null });
    await processarComandoEquipe(params);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(prisma.mensagemWhatsapp.create).not.toHaveBeenCalled();
    expect(auditoria.registrarLog).toHaveBeenCalledWith("cli1", null, "WHATSAPP_COMANDO_NAO_ENTENDIDO", expect.any(String));
  });

  it.each(["bom dia", "obrigada", "vou almoçar", "ok", "kkk", "Recebi algum contrato?"])(
    "conversa normal (\"%s\"): nem chama a IA, não responde nada, só registra no log",
    async (texto) => {
      prisma.mensagemWhatsapp.findFirst.mockImplementation(async (args: { where: { direcao?: string } }) =>
        args.where.direcao === "entrada" ? { id: "m1", texto, tipo: "text" } : null
      );
      prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
      await processarComandoEquipe(params);
      expect(anthropic.create).not.toHaveBeenCalled();
      expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
      expect(auditoria.registrarLog).toHaveBeenCalledWith("cli1", null, "WHATSAPP_COMANDO_NAO_ENTENDIDO", expect.stringContaining(texto));
    }
  );

  it("caso de 11/12: \"O Israel não está na sala\" 10 min depois do início → avisa o Israel e confirma à Pâmela", async () => {
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async (args: { where: { direcao?: string } }) =>
      args.where.direcao === "entrada" ? { id: "m1", texto: "O Israel não está na sala", tipo: "text" } : null
    );
    prisma.agendamento.findMany.mockResolvedValue([agendamento("i1", "Israel Lopes teste", -10)]);
    ia({ acao: "AVISAR_NA_SALA", paciente: "Israel", opcao: null });
    await processarComandoEquipe(params);
    expect(textosEnviados()).toEqual([
      [PACIENTE, expect.stringContaining("Olá, Israel! A Dra. já está na sala")],
      ["5511999041127", "Avisei Israel Lopes teste ✅"],
    ]);
  });

  it("áudio depois do pedido não cancela o pedido (só conta a última mensagem de texto)", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
    await processarComandoEquipe(params);
    expect(prisma.mensagemWhatsapp.findFirst.mock.calls[0][0].where).toMatchObject({ direcao: "entrada", tipo: "text" });
    expect(prisma.mensagemWhatsapp.findMany.mock.calls[0][0].where).toMatchObject({
      OR: [{ direcao: { not: "entrada" } }, { tipo: "text" }],
    });
    expect(textosEnviados().at(-1)).toEqual(["5511999041127", "Avisei Ana Souza ✅"]);
  });

  it("janela da paciente fechada e modelo desligado: não envia e explica à Pâmela", async () => {
    prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
    await processarComandoEquipe(params);
    expect(textosEnviados()).toHaveLength(1);
    expect(textosEnviados()[0][1]).toContain("Não consegui avisar Ana Souza");
    expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
  });

  it("janela fechada e modelo ativo: modelo aviso_dra_na_sala com o código do Meet", async () => {
    vi.stubEnv("WHATSAPP_AVISO_SALA_MODELO_ATIVO", "true");
    prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
    await processarComandoEquipe(params);
    expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith(PACIENTE, "aviso_dra_na_sala", ["Ana"], "abc-defg-hij", canal);
    expect(textosEnviados()[0][1]).toBe("Avisei Ana Souza ✅ (por modelo, janela de 24h fechada)");
  });

  describe("pedido de outra profissional (Juba)", () => {
    const paramsJuba = { ...params, telefoneEquipe: JUBA };

    it("janela da paciente aberta: avisa com o texto sem nome e responde à Juba", async () => {
      prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
      ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
      await processarComandoEquipe(paramsJuba);
      expect(textosEnviados()).toEqual([
        [PACIENTE, expect.stringContaining("Olá, Ana! A Dra. já está na sala")],
        [JUBA, "Avisei Ana Souza ✅"],
      ]);
    });

    it("janela fechada, modelo antigo ativo e v2 desligado: não manda o modelo com o nome da Pâmela", async () => {
      vi.stubEnv("WHATSAPP_AVISO_SALA_MODELO_ATIVO", "true");
      prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
      prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
      ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
      await processarComandoEquipe(paramsJuba);
      expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
      expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
      expect(textosEnviados()).toEqual([
        [JUBA, "Não consegui avisar a paciente: a conversa dela no WhatsApp está fechada. Avise por ligação."],
      ]);
      expect(auditoria.registrarLog).toHaveBeenCalledWith("cli1", null, "WHATSAPP_AVISO_SALA", expect.stringContaining("NÃO enviado para Ana Souza"));
    });

    it("janela fechada e v2 ativo: modelo aviso_dra_na_sala_v2", async () => {
      vi.stubEnv("WHATSAPP_AVISO_SALA_V2_ATIVO", "true");
      prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
      prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
      ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
      await processarComandoEquipe(paramsJuba);
      expect(envio.enviarTemplateCorpoBotaoUrl).toHaveBeenCalledWith(PACIENTE, "aviso_dra_na_sala_v2", ["Ana"], "abc-defg-hij", canal);
      expect(textosEnviados()).toEqual([[JUBA, "Avisei Ana Souza ✅ (por modelo, janela de 24h fechada)"]]);
    });
  });

  it("aviso repetido em menos de 10 min: não envia de novo", async () => {
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    prisma.mensagemWhatsapp.findFirst.mockImplementation(async (args: { where: { direcao?: string; tipo?: string } }) =>
      args.where.direcao === "entrada"
        ? { id: "m1", texto: "avisa ela", tipo: "text" }
        : args.where.tipo === "aviso_sala"
          ? { criadoEm: new Date(agora - 3 * 60_000) }
          : null
    );
    ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null });
    await processarComandoEquipe(params);
    expect(textosEnviados()).toEqual([["5511999041127", "Já avisei Ana Souza há 3 min. Não enviei de novo."]]);
  });

  it("falha na IA: avisa a Pâmela e não envia à paciente", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
    anthropic.create.mockRejectedValue(new Error("401"));
    await expect(processarComandoEquipe(params)).resolves.toBeUndefined();
    expect(textosEnviados()).toHaveLength(1);
    expect(textosEnviados()[0][0]).toBe("5511999041127");
  });

  describe("consultas (só leitura)", () => {
    function pergunta(texto: string) {
      prisma.mensagemWhatsapp.findFirst.mockImplementation(async (args: { where: { direcao?: string } }) =>
        args.where.direcao === "entrada" ? { id: "m1", texto, tipo: "text" } : null
      );
    }
    const consultar = (consulta: string, extra: Record<string, unknown> = {}) =>
      ia({ acao: "CONSULTAR", paciente: null, opcao: null, consulta, data: null, incluirCanceladas: false, ...extra });
    // Sessão no formato do SELECT de consultaEquipe.ts.
    function linha(id: string, nome: string, inicioMin: number, extra: Record<string, unknown> = {}) {
      return {
        id,
        inicio: new Date(agora + inicioMin * 60_000),
        duracaoMin: 45,
        status: "AGENDADA",
        arquivada: false,
        linkMeet: "https://meet.google.com/abc-defg-hij",
        confirmada: false,
        confirmacaoDiaEnviadaEm: null,
        confirmacaoDiaResposta: null,
        alunoId: null,
        tipoSessao: { ehOnline: true },
        paciente: { nome, tipoSessao: null },
        aluno: null,
        ...extra,
      };
    }

    it("\"qual o próximo paciente?\": responde com nome e horário, grava a pergunta e a resposta no log", async () => {
      pergunta("qual o próximo paciente e qual horário?");
      consultar("PROXIMA_SESSAO");
      prisma.agendamento.findMany.mockResolvedValue([linha("a1", "Ana Souza", 60)]);
      await processarComandoEquipe(params);

      expect(textosEnviados()).toEqual([["5511999041127", expect.stringMatching(/^Próxima: Ana Souza, hoje \(.+\) às .+ \(online\)$/)]]);
      const where = prisma.agendamento.findMany.mock.calls.at(-1)![0].where;
      expect(where).toMatchObject({ clinicaId: "cli1", arquivada: false, status: { in: ["AGENDADA", "REAGENDADA"] } });
      expect(where.profissionalId).toBeUndefined(); // clínica toda
      expect(auditoria.registrarLog).toHaveBeenCalledWith(
        "cli1",
        null,
        "WHATSAPP_CONSULTA_EQUIPE",
        expect.stringMatching(/qual o próximo paciente.*PROXIMA_SESSAO.*Resposta: "Próxima: Ana Souza/)
      );
      expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
    });

    it("a IA recebe o calendário (hoje, amanhã, dias da semana) para converter \"na quarta\" em data", async () => {
      pergunta("quem eu tenho na quarta?");
      consultar("AGENDA_DIA", { data: "2026-12-16" });
      prisma.agendamento.findMany.mockResolvedValue([]);
      await processarComandoEquipe(params);
      expect(anthropic.create.mock.calls[0][0].system).toMatch(/- Calendário:\n {2}- \d{4}-\d{2}-\d{2}: .+ \(ontem\)/);
      expect(prisma.agendamento.findMany.mock.calls.at(-1)![0].where.inicio).toEqual({
        gte: new Date("2026-12-16T03:00:00Z"),
        lt: new Date("2026-12-17T03:00:00Z"),
      });
      expect(textosEnviados()).toEqual([["5511999041127", "Quarta-feira, 16/12: nenhuma sessão."]]);
    });

    it("paciente com nome parecido: pergunta qual, não chuta e não consulta sessões", async () => {
      pergunta("que horas é a sessão da Ana?");
      consultar("SESSAO_PACIENTE", { paciente: "Ana" });
      prisma.paciente.findMany.mockResolvedValue([
        { id: "p1", nome: "Ana Souza", statusGeral: "ATIVO" },
        { id: "p2", nome: "Ana Lima", statusGeral: "ATIVO" },
      ]);
      await processarComandoEquipe(params);
      expect(textosEnviados()[0][1]).toBe('Encontrei mais de uma paciente com "Ana":\n• Ana Lima\n• Ana Souza\nQual delas? Responda com o nome completo.');
      const porPaciente = prisma.agendamento.findMany.mock.calls.filter((c) => typeof c[0].where.pacienteId === "string");
      expect(porPaciente).toEqual([]);
    });

    it("paciente não encontrada: diz que não achou", async () => {
      pergunta("a Zuleica confirmou?");
      consultar("CONFIRMACAO_PACIENTE", { paciente: "Zuleica" });
      prisma.paciente.findMany.mockResolvedValue([{ id: "p1", nome: "Ana Souza", statusGeral: "ATIVO" }]);
      await processarComandoEquipe(params);
      expect(textosEnviados()[0][1]).toBe('Não encontrei paciente com o nome "Zuleica". Pode mandar o nome completo?');
    });

    it("\"qual o link da Ana Souza?\": lê as sessões da paciente e responde com o link", async () => {
      pergunta("qual o link da Ana Souza?");
      consultar("MODALIDADE_PACIENTE", { paciente: "Ana Souza" });
      prisma.paciente.findMany.mockResolvedValue([{ id: "p1", nome: "Ana Souza", statusGeral: "ATIVO" }]);
      prisma.agendamento.findMany.mockResolvedValue([linha("a1", "Ana Souza", 60)]);
      await processarComandoEquipe(params);
      expect(prisma.agendamento.findMany.mock.calls.at(-1)![0].where).toEqual({ clinicaId: "cli1", pacienteId: "p1" });
      expect(textosEnviados()[0][1]).toMatch(/^A próxima sessão de Ana Souza \(hoje .+\) é online\. Link: https:\/\/meet\.google\.com\/abc-defg-hij$/);
    });

    it("\"quantas sessões a Ana ainda tem?\": pacote de referência do Funil", async () => {
      pergunta("quantas sessões a Ana ainda tem?");
      consultar("PACOTE_PACIENTE", { paciente: "Ana" });
      prisma.paciente.findMany.mockResolvedValue([{ id: "p1", nome: "Ana Souza", statusGeral: "ATIVO" }]);
      const inicioPacote = new Date(agora - 10 * 24 * 3600_000);
      prisma.paciente.findFirst.mockResolvedValue({
        pacotes: [{ id: "pc1", tipo: "MENSAL", status: "ATIVO", dataInicial: inicioPacote, criadoEm: inicioPacote, validadeExtraDias: 0 }],
        agendamentos: [
          { pacoteId: "pc1", inicio: new Date(agora - 3 * 24 * 3600_000), status: "REALIZADA", arquivada: false, criadoEm: inicioPacote, tipoSessao: null },
          { pacoteId: "pc1", inicio: new Date(agora + 4 * 24 * 3600_000), status: "AGENDADA", arquivada: false, criadoEm: inicioPacote, tipoSessao: null },
          { pacoteId: "pc1", inicio: new Date(agora + 11 * 24 * 3600_000), status: "AGENDADA", arquivada: false, criadoEm: inicioPacote, tipoSessao: null },
        ],
      });
      await processarComandoEquipe(params);
      expect(textosEnviados()[0][1]).toMatch(/^Ana Souza — pacote Mensal: 1 de 3 sessões feitas, faltam 2 sessões\. Validade até \d{2}\/\d{2}\/\d{4}\.$/);
    });

    it("conversa marcada como \"aguardando humano\" (celular escreveu): a equipe é respondida mesmo assim", async () => {
      prisma.conversaWhatsapp.findUnique.mockResolvedValue({ estado: "aguardando_humano" });
      pergunta("qual o próximo paciente?");
      consultar("PROXIMA_SESSAO");
      prisma.agendamento.findMany.mockResolvedValue([]);
      await processarComandoEquipe(params);
      expect(textosEnviados()).toEqual([["5511999041127", "Não há próxima sessão agendada."]]);
    });

    it("falha no banco: avisa a equipe que não conseguiu consultar", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      pergunta("quem eu tenho hoje?");
      consultar("AGENDA_DIA");
      // 1ª leitura: sessões de hoje (aviso de sala); 2ª: a consulta.
      prisma.agendamento.findMany.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("db fora"));
      await processarComandoEquipe(params);
      expect(textosEnviados()).toEqual([["5511999041127", "Não consegui consultar a agenda agora. Pode tentar de novo em instantes?"]]);
    });

    it("pedido de mudança: não faz nada, responde a frase fixa, avisa a equipe e registra no log", async () => {
      pergunta("cancela a sessão da Ana amanhã");
      ia({ acao: "PEDIDO_ACAO", paciente: "Ana", opcao: null, consulta: null, data: null, incluirCanceladas: false });
      aviso.enviarAvisoEquipe.mockResolvedValue([{ numero: "5511950329645", forma: "livre", sucesso: true }]);
      await processarComandoEquipe(params);

      expect(textosEnviados()).toEqual([["5511999041127", "Isso eu ainda não consigo fazer por aqui, o Israel vai cuidar."]]);
      expect(aviso.enviarAvisoEquipe).toHaveBeenCalledWith(expect.stringContaining("Pedido: cancela a sessão da Ana amanhã"));
      expect(prisma.paciente.findMany).not.toHaveBeenCalled();
      expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
      expect(envio.enviarTemplateCorpoBotaoUrl).not.toHaveBeenCalled();
      expect(auditoria.registrarLog).toHaveBeenCalledWith(
        "cli1",
        null,
        "WHATSAPP_PEDIDO_ACAO_EQUIPE",
        expect.stringMatching(/cancela a sessão da Ana amanhã.*Isso eu ainda não consigo.*Aviso à equipe: enviado/)
      );
    });

    it("o comando de sala continua igual no meio das consultas", async () => {
      pergunta("avise a paciente que estou na sala");
      ia({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null, consulta: null, data: null, incluirCanceladas: false });
      prisma.agendamento.findMany.mockResolvedValue([agendamento("a1", "Ana Souza", 5)]);
      await processarComandoEquipe(params);
      expect(textosEnviados().at(-1)).toEqual(["5511999041127", "Avisei Ana Souza ✅"]);
    });
  });

  it("não é a última mensagem do lote (rajada): não faz nada", async () => {
    prisma.mensagemWhatsapp.findFirst.mockResolvedValue({ id: "m2", texto: "x", tipo: "text" });
    await processarComandoEquipe(params);
    expect(anthropic.create).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
  });
});
