/* eslint-disable @typescript-eslint/no-explicit-any -- payloads da Meta e Prisma falso nos testes */
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FRASE_AUTORIDADE_DRA } from "@/lib/ia/leadRegras";
import { criarPrismaMemoria } from "./prismaMemoria.testeUtil";

// Webhook → IA lead/paciente de ponta a ponta, com banco em memória
// (ARCHITECTURE.md §10.33): mensagem repetida, edição, várias mensagens
// seguidas e mensagem nova no meio do envio. Só a IA (Anthropic) e o envio à
// Meta são falsos.

const banco = vi.hoisted(() => ({ prisma: null as any }));
const tarefas = vi.hoisted(() => ({ lista: [] as Promise<unknown>[] }));
const anthropic = vi.hoisted(() => ({ create: vi.fn() }));
const envio = vi.hoisted(() => ({
  enviarDigitando: vi.fn(),
  enviarMensagemLivre: vi.fn(),
  enviarBotoes: vi.fn(),
  enviarDocumento: vi.fn(),
  enviarTemplateCorpo: vi.fn(),
  enviarTemplateCorpoBotaoUrl: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return banco.prisma;
  },
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => unknown) => {
    tarefas.lista.push(Promise.resolve().then(fn));
  },
}));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: anthropic.create };
  },
}));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/ia/responderWhatsapp", () => ({
  MODELO: "modelo-teste",
  enviarNotificacaoHumano: vi.fn(),
  responderMensagemWhatsapp: vi.fn(),
}));
vi.mock("@/lib/whatsapp/confirmacaoDiaEnvio", () => ({ planejarRespostaConfirmacaoDia: vi.fn(async () => null) }));
vi.mock("@/lib/whatsapp/lembrete30minEnvio", () => ({ houveLembrete30minRecente: vi.fn(async () => false) }));
const curso = vi.hoisted(() => ({ consultarAlunoDoCurso: vi.fn() }));
vi.mock("@/lib/whatsapp/alunosCursoSheets", () => curso);
vi.mock("@/lib/whatsapp/leadsPlanilhaEnvio", () => ({ processarStatusLeadsPlanilha: vi.fn() }));
vi.mock("@/lib/ia/comandoEquipe", () => ({ processarComandoEquipe: vi.fn() }));
vi.mock("@/lib/ia/leadRegras", async (original) => ({
  ...(await original<typeof import("@/lib/ia/leadRegras")>()),
  tempoDigitacaoMs: () => 0,
}));

import { POST } from "./route";
import { enviarNotificacaoHumano } from "@/lib/ia/responderWhatsapp";
import { planejarRespostaConfirmacaoDia } from "@/lib/whatsapp/confirmacaoDiaEnvio";
import { CONFIG_FILA } from "@/lib/ia/filaResposta";

const SEGREDO = "segredo-teste";
const PHONE_NUMBER_ID = "104795336055685";
const TELEFONE = "5585999990000";

let seqWamid = 0;
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

function payloadMensagens(mensagens: object[]) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: PHONE_NUMBER_ID },
              contacts: [{ wa_id: TELEFONE, profile: { name: "Elisangela" } }],
              messages: mensagens,
            },
          },
        ],
      },
    ],
  };
}

function texto(body: string, id = `wamid.in${++seqWamid}`) {
  return { from: TELEFONE, id, timestamp: "1766275000", type: "text", text: { body } };
}

async function postar(payload: object) {
  const corpo = JSON.stringify(payload);
  const assinatura = "sha256=" + crypto.createHmac("sha256", SEGREDO).update(corpo).digest("hex");
  const req = new Request("https://agenda.teste/api/whatsapp/webhook", {
    method: "POST",
    body: corpo,
    headers: { "x-hub-signature-256": assinatura },
  });
  return POST(req as any);
}

// Espera todas as tarefas do after(), inclusive as agendadas enquanto outras rodavam.
async function terminarTarefas() {
  let vistas = 0;
  while (vistas < tarefas.lista.length) {
    vistas = tarefas.lista.length;
    await Promise.all(tarefas.lista);
  }
}

function respostaIa(mensagens: { texto: string; botoes?: string[] }[]) {
  return {
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text: JSON.stringify({
          mensagens: mensagens.map((m) => ({ texto: m.texto, botoes: m.botoes ?? [] })),
          passarParaHumano: null,
          encerrar: false,
          acolhimentoTriste: false,
        }),
      },
    ],
  };
}

const enviados = () => [
  ...envio.enviarMensagemLivre.mock.calls.map((c) => c[1] as string),
  ...envio.enviarBotoes.mock.calls.map((c) => c[1] as string),
];
const ultimaFalaDaPessoa = (chamada: number) => {
  const turnos = anthropic.create.mock.calls[chamada][0].messages as { role: string; content: string }[];
  return turnos[turnos.length - 1];
};
const conversa = () => banco.prisma.conversaWhatsapp.linhas[0];
const entradas = () => banco.prisma.mensagemWhatsapp.linhas.filter((m: any) => m.direcao === "entrada");

beforeEach(() => {
  vi.clearAllMocks();
  anthropic.create.mockReset(); // descarta respostas "Once" que sobraram de outro teste
  tarefas.lista = [];
  curso.consultarAlunoDoCurso.mockResolvedValue({ situacao: "nao_sei" });
  banco.prisma = criarPrismaMemoria();
  banco.prisma.canalWhatsApp.linhas.push({
    id: "canal1",
    clinicaId: "cli1",
    phoneNumberId: PHONE_NUMBER_ID,
    accessToken: "tok",
    ativo: true,
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("WHATSAPP_APP_SECRET", SEGREDO);
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "numero-da-agenda");
  vi.stubEnv("WHATSAPP_IA_ATIVA", "");
  vi.stubEnv("WHATSAPP_IA_LEAD_ATIVA", "true");
  vi.stubEnv("WHATSAPP_LEAD_CANAL_SOMENTE_TESTE", "false");
  vi.stubEnv("WHATSAPP_IA_PACIENTE_ATIVA", "");
  vi.stubEnv("WHATSAPP_NUMEROS_EQUIPE", "");
  vi.stubEnv("WHATSAPP_IA_ESPERA_SEGUNDOS", "0.08");
  CONFIG_FILA.intervaloTravaMs = 10;
  let n = 0;
  const ok = async () => ({ sucesso: true, wamid: `wamid.out${++n}` });
  envio.enviarMensagemLivre.mockImplementation(ok);
  envio.enviarBotoes.mockImplementation(ok);
  envio.enviarDocumento.mockImplementation(ok);
  anthropic.create.mockResolvedValue(respostaIa([{ texto: "Resposta 1" }, { texto: "Vamos agendar?", botoes: ["SIM"] }]));
});

describe("webhook: idempotência", () => {
  it("mesma mensagem (mesmo wamid) duas vezes, em sequência e em paralelo: grava uma vez e responde uma vez", async () => {
    const m = texto("Oi, quero saber da avaliação");
    const respostas = await Promise.all([postar(payloadMensagens([m])), postar(payloadMensagens([m]))]);
    await postar(payloadMensagens([m])); // reenvio da Meta depois
    for (const r of respostas) expect(r.status).toBe(200);
    await terminarTarefas();

    expect(entradas()).toHaveLength(1);
    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(enviados()).toEqual(["Resposta 1", "Vamos agendar?"]);
  });

  it("responde 200 à Meta antes da IA (a IA roda depois, no after)", async () => {
    const r = await postar(payloadMensagens([texto("Oi")]));
    expect(r.status).toBe(200);
    expect(anthropic.create).not.toHaveBeenCalled();
    await terminarTarefas();
    expect(anthropic.create).toHaveBeenCalledTimes(1);
  });
});

describe("webhook: edição de mensagem", () => {
  it("caso real (Rafaela, 21/12): edição durante a espera não gera segunda resposta e a IA lê o texto editado", async () => {
    const original = texto("Meu refluxo me dá queimação na garganta");
    await postar(payloadMensagens([original]));
    await postar(
      payloadMensagens([
        {
          from: TELEFONE,
          id: "wamid.edicao1",
          timestamp: "1766275010",
          type: "edit",
          edit: {
            original_message_id: original.id,
            message: { type: "text", text: { body: "Meu refluxo me dá queimação na garganta e falar muito tempo piora" } },
          },
        },
      ])
    );
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(ultimaFalaDaPessoa(0).content).toBe("Meu refluxo me dá queimação na garganta e falar muito tempo piora");
    expect(entradas()).toHaveLength(1); // a edição não vira mensagem nova
    expect(enviados()).toHaveLength(2);
  });

  it("edição depois da resposta: só atualiza o texto gravado, sem nova resposta", async () => {
    const original = texto("Tenho rouquidao");
    await postar(payloadMensagens([original]));
    await terminarTarefas();
    await postar(
      payloadMensagens([
        { from: TELEFONE, id: "wamid.edicao2", type: "edit", edit: { original_message_id: original.id, message: { type: "text", text: { body: "Tenho rouquidão" } } } },
      ])
    );
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(entradas()[0].texto).toBe("Tenho rouquidão");
  });

  it("edição que a Meta não consegue entregar (unsupported/edit): nada gravado, nenhuma resposta", async () => {
    await postar(payloadMensagens([texto("Oi")]));
    await terminarTarefas();
    await postar(payloadMensagens([{ from: TELEFONE, id: "wamid.unsup", type: "unsupported", unsupported: { type: "edit" } }]));
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(entradas()).toHaveLength(1);
  });

  it("mensagem apagada (revoke): gravada, sem resposta", async () => {
    await postar(payloadMensagens([texto("Oi")]));
    await terminarTarefas();
    await postar(payloadMensagens([{ from: TELEFONE, id: "wamid.rev", type: "revoke", revoke: { original_message_id: "x" } }]));
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(entradas()).toHaveLength(2);
  });
});

describe("webhook: espera e várias mensagens seguidas", () => {
  it("caso real (Elisangela, 20/12): 3 mensagens em sequência rápida → uma resposta só, lendo as 3", async () => {
    await postar(payloadMensagens([texto("Fenda vocal hipertensa dos cornetos")]));
    await esperar(20);
    await postar(payloadMensagens([texto("Sofro de esofagite tbm trato já")]));
    await esperar(20);
    await postar(payloadMensagens([texto("E gastrite")]));
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(ultimaFalaDaPessoa(0)).toEqual({
      role: "user",
      content: "Fenda vocal hipertensa dos cornetos\nSofro de esofagite tbm trato já\nE gastrite",
    });
    expect(enviados()).toEqual(["Resposta 1", "Vamos agendar?"]);
    expect(conversa().iaProcessandoEm).toBeNull(); // trava solta no fim
  });

  it("mensagem nova no meio do envio: não manda o resto e responde de novo com a conversa atualizada", async () => {
    anthropic.create
      .mockResolvedValueOnce(respostaIa([{ texto: "Ela é uma profissional renomada, que possui metodologia própria." }, { texto: "Vamos agendar sua avaliação?", botoes: ["SIM"] }]))
      .mockResolvedValueOnce(respostaIa([{ texto: "Atendemos online, para qualquer lugar do Brasil." }, { texto: "Prefere manhã ou tarde?", botoes: ["MANHÃ", "TARDE"] }]));
    let novaMensagem: Promise<unknown> | null = null;
    envio.enviarMensagemLivre.mockImplementation(async (_tel: string, t: string) => {
      if (t.startsWith("Ela é uma profissional") && !novaMensagem) {
        // A pessoa escreve enquanto o 1º balão está saindo.
        novaMensagem = esperar(5).then(() => postar(payloadMensagens([texto("Mais vcs acompanham de longe ?")])));
        await novaMensagem;
      }
      return { sucesso: true, wamid: `wamid.out.${t.length}` };
    });

    await postar(payloadMensagens([texto("Tenho nódulos")]));
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(2);
    // O convite planejado não saiu por cima da pergunta nova.
    expect(enviados()).toEqual([
      "Ela é uma profissional renomada, que possui metodologia própria.",
      "Atendemos online, para qualquer lugar do Brasil.",
      "Prefere manhã ou tarde?",
    ]);
    // A segunda chamada leu o balão que saiu e a pergunta nova, por último.
    const turnos = anthropic.create.mock.calls[1][0].messages;
    expect(turnos.slice(-2)).toEqual([
      { role: "assistant", content: "Ela é uma profissional renomada, que possui metodologia própria." },
      { role: "user", content: "Mais vcs acompanham de longe ?" },
    ]);
  });

  it("conversa com trava de outro processamento: quem chegou depois espera a vez, não responde em paralelo", async () => {
    let liberar!: () => void;
    anthropic.create.mockImplementationOnce(
      () => new Promise((r) => (liberar = () => r(respostaIa([{ texto: "Primeira resposta" }]))))
    );
    await postar(payloadMensagens([texto("Oi")]));
    while (!liberar) await esperar(5); // 1ª chamada já está na IA, com a trava
    expect(conversa().iaProcessandoPor).not.toBeNull();
    await postar(payloadMensagens([texto("Tudo bem?")]));
    await esperar(150); // passou a espera da 2ª: ela está aguardando a trava
    expect(anthropic.create).toHaveBeenCalledTimes(1);
    liberar();
    await terminarTarefas();

    // A 1ª viu a mensagem nova antes de enviar e desistiu; a 2ª respondeu as duas.
    expect(anthropic.create).toHaveBeenCalledTimes(2);
    expect(ultimaFalaDaPessoa(1).content).toBe("Oi\nTudo bem?");
    expect(enviados()).toEqual(["Resposta 1", "Vamos agendar?"]);
  });
});

describe("webhook: modo paciente usa a mesma fila", () => {
  it("3 mensagens seguidas de paciente → uma resposta só", async () => {
    vi.stubEnv("WHATSAPP_IA_PACIENTE_ATIVA", "true");
    vi.stubEnv("WHATSAPP_IA_PACIENTE_SOMENTE_TESTE", "false");
    banco.prisma.paciente.linhas.push({
      id: "p1",
      clinicaId: "cli1",
      telefone: TELEFONE,
      statusGeral: "ATIVO",
      nome: "Roseane Mendes",
      tipoSessao: { ehOnline: true },
      pacotes: [],
      agendamentos: [],
    });
    anthropic.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({ mensagens: ["Oi, Roseane!", "Sua próxima sessão é quinta, às 10h."], passarParaHumano: null, acolhimentoTriste: false }) }],
    });
    // Conversa já com a janela aberta e sem equipe nas últimas 24h.
    await postar(payloadMensagens([texto("Oi")]));
    await esperar(10);
    await postar(payloadMensagens([texto("Quando é minha sessão?")]));
    await esperar(10);
    await postar(payloadMensagens([texto("?")]));
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(ultimaFalaDaPessoa(0).content).toBe("Oi\nQuando é minha sessão?\n?");
    expect(enviados()).toEqual(["Oi, Roseane!", "Sua próxima sessão é quinta, às 10h."]);
  });
});

describe("caso de 21/12 (número de teste, rouquidão + sem voz + refluxo)", () => {
  const TRES = ["oi, tenho rouquidão", "fico sem voz no fim do dia", "tamem tenho refluxo"];
  const VALIDACAO =
    "Israel, rouquidão, ficar sem voz no fim do dia e ainda o refluxo incomodam bastante. Para cuidar disso, você está no lugar certo: a Dra. Pâmela é expert em Comunicação e Voz profissional, com mais de 25 anos de experiência.";
  const CONVITE = "O próximo passo é a avaliação com a Dra. Pâmela, pra chegarmos exatamente no que a sua voz precisa. Vamos agendar sua avaliação?";

  async function mandarAsTres() {
    // Mesmos intervalos do teste real (00:36:09, :16, :24), em escala.
    await postar(payloadMensagens([texto(TRES[0])]));
    await esperar(14);
    await postar(payloadMensagens([texto(TRES[1])]));
    await esperar(16);
    await postar(payloadMensagens([texto(TRES[2])]));
    await terminarTarefas();
  }

  function pacienteDoNumero(statusGeral: string) {
    banco.prisma.paciente.linhas.push({
      id: "p1", clinicaId: "cli1", telefone: TELEFONE, statusGeral, nome: "Israel Lopes teste",
      tipoSessao: null, pacotes: [], agendamentos: [],
    });
  }

  it("como LEAD: uma resposta só, com as 3 mensagens, que segue o roteiro sem passar para humano", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-21T04:00:20Z")); // Especial de Natal valendo
    onTestFinished(() => void vi.useRealTimers());
    anthropic.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({
        mensagens: [{ texto: VALIDACAO, botoes: [], enviarMidiaKitDepois: true }, { texto: CONVITE, botoes: ["SIM", "TIRAR DÚVIDAS"] }],
        passarParaHumano: null, encerrar: false, acolhimentoTriste: false,
      }) }],
    });
    await mandarAsTres();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    const chamada = anthropic.create.mock.calls[0][0];
    expect(chamada.system).toContain("Instruções da IA — modo LEAD");
    expect(chamada.system).toContain("**Queixa de saúde ligada à voz**");
    expect(ultimaFalaDaPessoa(0).content).toBe(TRES.join("\n"));
    // A IA não mandou o Especial de Natal: a plataforma insere antes do convite (§10.34).
    const textos = enviados();
    // E a frase da autoridade, que a IA esqueceu, entra antes do PDF.
    expect(textos[0]).toBe(`${VALIDACAO} ${FRASE_AUTORIDADE_DRA}`);
    expect(textos[1]).toMatch(/^🎄✨ \*ESPECIAL DE NATAL/);
    expect(textos[2]).toBe(CONVITE);
    expect(envio.enviarDocumento).toHaveBeenCalledTimes(1);
    expect(conversa().estado).toBe("aberta");
  });

  it("interrompida depois do acolhimento: a resposta seguinte lê as 3 mensagens e recebe o aviso para continuar o roteiro", async () => {
    const ACOLHIMENTO = "Israel, perder a voz no fim do dia e lidar com rouquidão é bem incômodo mesmo.";
    anthropic.create
      .mockResolvedValueOnce(respostaIa([{ texto: ACOLHIMENTO }, { texto: CONVITE, botoes: ["SIM", "TIRAR DÚVIDAS"] }]))
      .mockResolvedValueOnce(respostaIa([{ texto: VALIDACAO }, { texto: CONVITE, botoes: ["SIM", "TIRAR DÚVIDAS"] }]));
    let terceira: Promise<unknown> | null = null;
    envio.enviarMensagemLivre.mockImplementation(async (_tel: string, t: string) => {
      if (t === ACOLHIMENTO && !terceira) {
        terceira = esperar(5).then(() => postar(payloadMensagens([texto(TRES[2])])));
        await terceira;
      }
      return { sucesso: true, wamid: `wamid.out.${t.length}` };
    });
    await postar(payloadMensagens([texto(TRES[0])]));
    await esperar(10);
    await postar(payloadMensagens([texto(TRES[1])]));
    await terminarTarefas();

    expect(anthropic.create).toHaveBeenCalledTimes(2);
    expect(anthropic.create.mock.calls[0][0].system).not.toContain("Sua resposta anterior ficou pela metade");
    const segunda = anthropic.create.mock.calls[1][0];
    expect(segunda.system).toContain("Sua resposta anterior ficou pela metade");
    expect(segunda.messages).toEqual([
      { role: "user", content: `${TRES[0]}\n${TRES[1]}` },
      { role: "assistant", content: ACOLHIMENTO },
      { role: "user", content: TRES[2] },
    ]);
    expect(enviados()).toEqual([ACOLHIMENTO, VALIDACAO, CONVITE]);
    expect(conversa().estado).toBe("aberta");
  });

  it("o que aconteceu no teste real: o número tem cadastro de paciente ATIVO, então quem responde é a IA do paciente", async () => {
    vi.stubEnv("WHATSAPP_IA_PACIENTE_ATIVA", "true");
    vi.stubEnv("WHATSAPP_LEAD_TESTE_NUMEROS", TELEFONE);
    pacienteDoNumero("ATIVO");
    anthropic.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({ mensagens: ["Israel, perder a voz no fim do dia e lidar com rouquidão é bem incômodo mesmo.", "Vamos verificar aqui e já te retornamos 🙏"], passarParaHumano: { resumo: "rouquidão e refluxo" }, acolhimentoTriste: false }) }],
    });
    await mandarAsTres();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(anthropic.create.mock.calls[0][0].system).toContain("Instruções da IA — modo PACIENTE");
  });

  it("com o cadastro FINALIZADO, o mesmo número vai para a IA do lead", async () => {
    vi.stubEnv("WHATSAPP_IA_PACIENTE_ATIVA", "true");
    vi.stubEnv("WHATSAPP_LEAD_TESTE_NUMEROS", TELEFONE);
    pacienteDoNumero("FINALIZADO");
    await mandarAsTres();

    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(anthropic.create.mock.calls[0][0].system).toContain("Instruções da IA — modo LEAD");
  });
});

describe("lead em balões separados (§10.34)", () => {
  // Os testes que dependem do Natal fixam a data (21/12 ou 24/12) e voltam ao relógio real no fim.
  afterEach(() => vi.useRealTimers());
  const TRES = ["OI, tenho rouquidão", "Fico sem voz no fim do dia", "também tenho refluxo"];
  const A = "Oi, Israel! Tudo bem? Me chamo Daiane, sou assistente da Dra. Pâmela Rachid.";
  const B = "Israel, rouquidão, ficar sem voz no fim do dia e ainda o refluxo incomodam bastante.";
  const C =
    "Para cuidar disso, você está no lugar certo: a Dra. Pâmela é expert em Comunicação e Voz profissional. Ela é uma profissional renomada, que possui metodologia e protocolos em Voz Profissional e Comunicação protegidos por direitos autorais, tamanha a satisfação de seus clientes.";
  const E =
    "🎄✨ *ESPECIAL DE NATAL | FONO PÂMELA RACHID* ✨🎄\n\nPara fechar o ano cuidando da sua voz, a Avaliação está com um valor especial de Natal: 🎁\nde ~R$ 800,00~ por apenas *R$ 400,00* ❤️\n\n⏳ Promoção válida somente até o dia *23/12/2026*. As vagas são limitadas!";
  const F = "O próximo passo é a avaliação com a Dra. Pâmela, pra chegarmos exatamente no que a sua voz precisa. Vamos agendar sua avaliação?";

  function primeiraResposta(extra: { abrirComEntendi?: boolean } = {}) {
    return {
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({
        mensagens: [
          { texto: A, botoes: [] },
          { texto: extra.abrirComEntendi ? `Entendi que ${B.charAt(0).toLowerCase()}${B.slice(1)}` : B, botoes: [] },
          { texto: C, botoes: [], enviarMidiaKitDepois: true },
          { texto: E, botoes: [] },
          { texto: F, botoes: ["SIM", "TIRAR DÚVIDAS"] },
        ],
        passarParaHumano: null, encerrar: false, acolhimentoTriste: false,
      }) }],
    };
  }

  // Ordem de tudo que sai para a Meta: "digitando", textos, PDF e botões.
  function registrarOrdem() {
    const ordem: string[] = [];
    let n = 0;
    const ok = async () => ({ sucesso: true, wamid: `wamid.ord${++n}` });
    envio.enviarDigitando.mockImplementation(async () => void ordem.push("digitando"));
    envio.enviarMensagemLivre.mockImplementation(async (_t: string, texto: string) => (ordem.push(texto.slice(0, 20)), ok()));
    envio.enviarBotoes.mockImplementation(async (_t: string, texto: string) => (ordem.push(`[botões] ${texto.slice(0, 20)}`), ok()));
    envio.enviarDocumento.mockImplementation(async () => (ordem.push("[PDF]"), ok()));
    return ordem;
  }

  async function mandarAsTres() {
    for (const [i, t] of TRES.entries()) {
      if (i) await esperar(12);
      await postar(payloadMensagens([texto(t)]));
    }
    await terminarTarefas();
  }

  it("1ª resposta: saudação, acolhimento, Dra., PDF com legenda, Natal e convite por último, cada um com \"digitando\" antes", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-21T04:00:20Z"));
    try {
      const ordem = registrarOrdem();
      anthropic.create.mockResolvedValue(primeiraResposta());
      await mandarAsTres();

      expect(anthropic.create).toHaveBeenCalledTimes(1);
      expect(ordem).toEqual([
        "digitando", A.slice(0, 20),
        "digitando", B.slice(0, 20),
        "digitando", C.slice(0, 20),
        "digitando", "[PDF]",
        "digitando", E.slice(0, 20),
        "digitando", `[botões] ${F.slice(0, 20)}`,
      ]);
      expect(envio.enviarDocumento.mock.calls[0][4]).toBe("Esse é o material de apresentação da Dra. Pâmela Rachid.");
      expect(conversa().estado).toBe("aberta");
    } finally {
      vi.useRealTimers();
    }
  });

  it("depois de 23/12 o Especial de Natal não sai, mesmo que a IA mande", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-24T15:00:00Z"));
    try {
      const ordem = registrarOrdem();
      anthropic.create.mockResolvedValue(primeiraResposta());
      await mandarAsTres();
      expect(ordem.filter((o) => o !== "digitando")).toEqual([A.slice(0, 20), B.slice(0, 20), C.slice(0, 20), "[PDF]", `[botões] ${F.slice(0, 20)}`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mensagem nunca começa com \"Entendi\"", async () => {
    anthropic.create.mockResolvedValue(primeiraResposta({ abrirComEntendi: true }));
    await mandarAsTres();
    expect(enviados()).toContain(B);
    for (const t of enviados()) expect(t).not.toMatch(/^\s*entendi/i);
  });

  it("a pessoa escreve entre o balão (c) e o PDF (d): nada mais sai e a conversa é reprocessada com tudo", async () => {
    const ordem = registrarOrdem();
    const nova = "vcs atendem online?";
    anthropic.create
      .mockResolvedValueOnce(primeiraResposta())
      .mockResolvedValueOnce(respostaIa([{ texto: "Atendemos online, para qualquer lugar do Brasil." }, { texto: F, botoes: ["SIM", "TIRAR DÚVIDAS"] }]));
    let escreveu: Promise<unknown> | null = null;
    envio.enviarMensagemLivre.mockImplementation(async (_t: string, t: string) => {
      ordem.push(t.slice(0, 20));
      if (t === C && !escreveu) {
        escreveu = esperar(5).then(() => postar(payloadMensagens([texto(nova)])));
        await escreveu;
      }
      return { sucesso: true, wamid: `wamid.c${t.length}` };
    });
    await mandarAsTres();

    expect(anthropic.create).toHaveBeenCalledTimes(2);
    // 1ª resposta parou depois do (c): sem PDF, sem Natal, sem convite.
    const primeira = ordem.slice(0, ordem.indexOf(C.slice(0, 20)) + 1).filter((o) => o !== "digitando");
    expect(primeira).toEqual([A.slice(0, 20), B.slice(0, 20), C.slice(0, 20)]);
    // A 2ª leu as 3 mensagens, os balões que saíram e a pergunta nova, por último.
    const turnos = anthropic.create.mock.calls[1][0].messages;
    expect(turnos).toEqual([
      { role: "user", content: TRES.join("\n") },
      { role: "assistant", content: [A, B, C].join("\n") },
      { role: "user", content: nova },
    ]);
    expect(anthropic.create.mock.calls[1][0].system).toContain("Sua resposta anterior ficou pela metade");
    expect(envio.enviarBotoes).toHaveBeenCalledTimes(1); // só o convite da 2ª resposta
  });
});

describe("bloco da apresentação: a plataforma garante a ordem (§10.34)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-21T04:00:20Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("IA pôs \"profissional renomada\" depois do PDF e esqueceu o Natal: PDF vai depois da autoridade e o Natal entra antes do convite", async () => {
    const ordem: string[] = [];
    envio.enviarMensagemLivre.mockImplementation(async (_t: string, t: string) => (ordem.push(t.slice(0, 18)), { sucesso: true, wamid: `w${ordem.length}` }));
    envio.enviarBotoes.mockImplementation(async (_t: string, t: string) => (ordem.push(`[botões] ${t.slice(0, 10)}`), { sucesso: true, wamid: `w${ordem.length}` }));
    envio.enviarDocumento.mockImplementation(async () => (ordem.push("[PDF]"), { sucesso: true, wamid: `w${ordem.length}` }));
    anthropic.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({
        mensagens: [
          { texto: "Oi, Israel! Tudo bem?", botoes: [] },
          { texto: "Para cuidar disso, você está no lugar certo.", botoes: [], enviarMidiaKitDepois: true },
          { texto: "Ela é uma profissional renomada, que possui metodologia própria.", botoes: [] },
          { texto: "Vamos agendar sua avaliação?", botoes: ["SIM", "TIRAR DÚVIDAS"] },
        ],
        passarParaHumano: null, encerrar: false, acolhimentoTriste: false,
      }) }],
    });
    await postar(payloadMensagens([texto("tenho rouquidão")]));
    await terminarTarefas();

    expect(ordem).toEqual([
      "Oi, Israel! Tudo b",
      "Para cuidar disso,",
      "Ela é uma profissi",
      "[PDF]",
      "🎄✨ *ESPECIAL DE N",
      "[botões] Vamos agen",
    ]);
  });

  it("Natal já enviado na conversa: não entra de novo", async () => {
    anthropic.create
      .mockResolvedValueOnce(respostaIa([{ texto: "🎄✨ *ESPECIAL DE NATAL | FONO PÂMELA RACHID* ✨🎄" }, { texto: "Qual é a sua queixa?" }]))
      .mockResolvedValueOnce({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({
          mensagens: [{ texto: "Você está no lugar certo.", botoes: [], enviarMidiaKitDepois: true }, { texto: "Vamos agendar?", botoes: ["SIM"] }],
          passarParaHumano: null, encerrar: false, acolhimentoTriste: false,
        }) }],
      });
    await postar(payloadMensagens([texto("quanto custa?")]));
    await terminarTarefas();
    await postar(payloadMensagens([texto("tenho rouquidão")]));
    await terminarTarefas();
    expect(enviados().filter((t) => /ESPECIAL DE NATAL/.test(t))).toHaveLength(1);
  });
});

describe("reação com emoji (§10.36)", () => {
  const reacao = (id = `wamid.reac${++seqWamid}`) => ({ from: TELEFONE, id, type: "reaction", reaction: { message_id: "wamid.x", emoji: "❤️" } });

  it("a) aluno só reage com ❤️: gravada, silêncio total", async () => {
    curso.consultarAlunoDoCurso.mockResolvedValue({ situacao: "sim", nome: "Ana", pedido: "1" });
    await postar(payloadMensagens([reacao()]));
    await terminarTarefas();
    expect(entradas()).toHaveLength(1);
    expect(anthropic.create).not.toHaveBeenCalled();
    expect(envio.enviarDigitando).not.toHaveBeenCalled();
    expect(enviados()).toEqual([]);
    expect(conversa().estado).toBe("aberta");
  });

  it("reação durante a espera: o texto anterior é respondido uma vez e ela não entra no histórico da IA", async () => {
    await postar(payloadMensagens([texto("Tenho rouquidão")]));
    await esperar(15);
    await postar(payloadMensagens([reacao()]));
    await terminarTarefas();
    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(anthropic.create.mock.calls[0][0].messages).toEqual([{ role: "user", content: "Tenho rouquidão" }]);
    expect(enviados()).toEqual(["Resposta 1", "Vamos agendar?"]);
  });

  it("texto e reação no mesmo lote: responde o texto", async () => {
    await postar(payloadMensagens([texto("Oi"), reacao()]));
    await terminarTarefas();
    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(enviados()).toHaveLength(2);
  });

  it("reação no meio do envio não interrompe a resposta", async () => {
    let reagiu = false;
    envio.enviarMensagemLivre.mockImplementation(async () => {
      if (!reagiu) {
        reagiu = true;
        await esperar(5);
        await postar(payloadMensagens([reacao()]));
      }
      return { sucesso: true, wamid: "wamid.outreac" };
    });
    await postar(payloadMensagens([texto("Oi")]));
    await terminarTarefas();
    expect(anthropic.create).toHaveBeenCalledTimes(1);
    expect(enviados()).toEqual(["Resposta 1", "Vamos agendar?"]);
  });

  it("a confirmação do dia continua recebendo a reação (aviso à equipe, como antes)", async () => {
    const tarefa = vi.fn(async () => {});
    vi.mocked(planejarRespostaConfirmacaoDia).mockResolvedValueOnce(tarefa);
    await postar(payloadMensagens([reacao()]));
    await terminarTarefas();
    expect(vi.mocked(planejarRespostaConfirmacaoDia).mock.calls[0][0].novas.map((m) => m.tipo)).toEqual(["reaction"]);
    expect(tarefa).toHaveBeenCalledTimes(1);
    expect(anthropic.create).not.toHaveBeenCalled();
  });
});

describe("curso e mentoria (§10.36)", () => {
  const saidaIa = (extra: object) => ({
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ passarParaHumano: null, encerrar: false, acolhimentoTriste: false, ...extra }) }],
  });
  const CONVITE = { texto: "Vamos agendar sua avaliação?", botoes: ["SIM", "TIRAR DÚVIDAS"] };

  it("aluno: instruções só do curso; PDF e convite que a IA mandar não saem", async () => {
    curso.consultarAlunoDoCurso.mockResolvedValue({ situacao: "sim", nome: "Ana Souza", pedido: "1234" });
    anthropic.create.mockResolvedValue(
      saidaIa({
        assunto: "AVALIACAO",
        mensagens: [{ texto: "Por nada! Conseguiu acessar o curso?", botoes: [], enviarMidiaKitDepois: true }, CONVITE],
      })
    );
    await postar(payloadMensagens([texto("obrigado")]));
    await terminarTarefas();
    const { system } = anthropic.create.mock.calls[0][0];
    expect(system).toContain("alunoDoCurso: sim (nome na compra: Ana Souza; pedido: 1234)");
    expect(system).not.toContain("## O roteiro");
    expect(system).not.toContain("ENVIAR_MIDIA_KIT");
    expect(enviados()).toEqual(["Por nada! Conseguiu acessar o curso?"]);
    expect(envio.enviarDocumento).not.toHaveBeenCalled();
    expect(conversa().estado).toBe("aberta");
  });

  it("d) reembolso sem passarParaHumano: o código passa para humano e avisa a equipe", async () => {
    curso.consultarAlunoDoCurso.mockResolvedValue({ situacao: "sim", nome: "Ana Souza", pedido: "1234" });
    anthropic.create.mockResolvedValue(
      saidaIa({ assunto: "REEMBOLSO", mensagens: [{ texto: "Seu pedido está anotado e vamos dar andamento.", botoes: [] }] })
    );
    await postar(payloadMensagens([texto("quero reembolso")]));
    await terminarTarefas();
    expect(enviados()).toEqual(["Seu pedido está anotado e vamos dar andamento."]);
    expect(conversa().estado).toBe("aguardando_humano");
    expect(vi.mocked(enviarNotificacaoHumano).mock.calls[0][0]).toMatch(/Resumo: REEMBOLSO CURSO.*Ana Souza.*1234/);
  });

  it("resposta que só tinha o convite: frase de retorno e passagem", async () => {
    anthropic.create.mockResolvedValue(saidaIa({ assunto: "CURSO", mensagens: [CONVITE] }));
    await postar(payloadMensagens([texto("e o curso?")]));
    await terminarTarefas();
    expect(enviados()).toEqual(["Vamos verificar aqui e já te retornamos 😊"]);
    expect(conversa().estado).toBe("aguardando_humano");
  });

  it("preço do curso sem link e com SIM / NÃO: sai com o link e sem botões; na resposta seguinte o link não repete", async () => {
    const link = "https://pamelarachid.com.br/voz-exponencial/";
    anthropic.create.mockResolvedValueOnce(
      saidaIa({ assunto: "CURSO", mensagens: [{ texto: "O curso está por R$ 197 à vista.", botoes: [] }, { texto: "Você já canta?", botoes: ["SIM", "NÃO"] }] })
    );
    anthropic.create.mockResolvedValueOnce(saidaIa({ assunto: "CURSO", mensagens: [{ texto: "Que bom! Fico à disposição.", botoes: [] }] }));
    await postar(payloadMensagens([texto("quanto custa o curso?")]));
    await terminarTarefas();
    await postar(payloadMensagens([texto("sim")]));
    await terminarTarefas();
    expect(envio.enviarBotoes).not.toHaveBeenCalled();
    expect(enviados()).toEqual([
      `O curso está por R$ 197 à vista.\n\nAqui está a página com todos os detalhes: ${link}`,
      "Você já canta?",
      "Que bom! Fico à disposição.",
    ]);
  });

  it("i) \"não sei\" (planilha fora do ar): a IA responde com o roteiro + curso", async () => {
    await postar(payloadMensagens([texto("tenho rouquidão")]));
    await terminarTarefas();
    const { system } = anthropic.create.mock.calls[0][0];
    expect(system).toContain("alunoDoCurso: não sei");
    expect(system).toContain("## O roteiro");
    expect(system).toContain("# Curso Voz Exponencial e Mentoria FonoElite");
    expect(enviados()).toEqual(["Resposta 1", "Vamos agendar?"]);
  });
});
