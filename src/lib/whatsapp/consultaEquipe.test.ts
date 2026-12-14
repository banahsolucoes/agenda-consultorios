import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  TEXTO_PEDIDO_ACAO,
  blocoCalendario,
  consultaPorPaciente,
  descreverDia,
  podeSerConsultaOuPedido,
  proximaSessao,
  resolverPaciente,
  respostaAgendaDia,
  respostaConfirmacaoPaciente,
  respostaModalidadePaciente,
  respostaPacotePaciente,
  respostaProximaSessao,
  respostaSessaoPaciente,
  textoAvisoPedidoAcao,
  textoQualPaciente,
  type PacienteConsulta,
  type SessaoConsulta,
} from "./consultaEquipe";
import { parametrosModeloAviso } from "./avisoEquipe";

const agora = new Date("2026-12-14T18:30:00Z"); // segunda-feira, 15h30 em SP
const em = (min: number) => new Date(agora.getTime() + min * 60_000);
const DIA = 24 * 60;
const sessao = (id: string, nome: string, inicioMin: number, extra: Partial<SessaoConsulta> = {}): SessaoConsulta => ({
  id,
  inicio: em(inicioMin),
  duracaoMin: 45,
  status: "AGENDADA",
  arquivada: false,
  nome,
  mentoria: false,
  ehOnline: true,
  linkMeet: "https://meet.google.com/abc-defg-hij",
  confirmada: false,
  confirmacaoEnviadaEm: null,
  confirmacaoResposta: null,
  ...extra,
});

describe("filtro antes da IA: pode ser pergunta ou pedido?", () => {
  const perguntas = [
    "qual o próximo paciente e qual horário?",
    "quem eu tenho hoje?",
    "quem tenho amanhã",
    "e na quarta?",
    "que horas é a sessão da Fulana?",
    "quantas sessões a Fulana ainda tem?",
    "até quando vale o pacote dela?",
    "a sessão da Fulana é online ou presencial?",
    "qual o link da Fulana?",
    "a Fulana confirmou?",
    "cancela a Ana",
    "remarca a Bia pra quinta",
  ];
  const conversaSolta = ["ok", "kkk", "obrigada!", "bom dia", "vou almoçar", "Recebi algum contrato?", "Ela Mandou outro vídeo", "👍"];
  it.each(perguntas)("vai para a IA: %s", (t) => expect(podeSerConsultaOuPedido(t)).toBe(true));
  it.each(conversaSolta)("silêncio sem IA: %s", (t) => expect(podeSerConsultaOuPedido(t)).toBe(false));
});

describe("datas em São Paulo", () => {
  it("hoje, amanhã, ontem e outro dia", () => {
    expect(descreverDia(em(0), agora)).toBe("hoje (segunda-feira, 14/12)");
    expect(descreverDia(em(DIA), agora)).toBe("amanhã (terça-feira, 15/12)");
    expect(descreverDia(em(-DIA), agora)).toBe("ontem (domingo, 13/12)");
    expect(descreverDia(em(2 * DIA), agora)).toBe("quarta-feira, 16/12");
  });
  it("virada do dia é a de SP, não a de UTC", () => {
    const noite = new Date("2026-12-15T01:30:00Z"); // 22h30 de segunda em SP
    expect(descreverDia(noite, agora)).toContain("hoje");
  });
  it("calendário para a IA: agora, ontem, hoje e os próximos 7 dias", () => {
    const b = blocoCalendario(agora);
    expect(b).toContain("- Agora: segunda-feira, 14/12/2026, 15h30 (horário de São Paulo)");
    expect(b).toContain("2026-12-13: domingo (ontem)");
    expect(b).toContain("2026-12-14: segunda-feira (hoje)");
    expect(b).toContain("2026-12-15: terça-feira (amanhã)");
    expect(b).toContain("2026-12-16: quarta-feira");
    expect(b).toContain("2026-12-21: segunda-feira");
  });
});

describe("paciente citada: nunca chuta", () => {
  const pacientes: PacienteConsulta[] = [
    { id: "1", nome: "Ana Souza", statusGeral: "ATIVO" },
    { id: "2", nome: "Ana Paula Lima", statusGeral: "FINALIZADO" },
    { id: "3", nome: "Bia Lima", statusGeral: "ATIVO" },
    { id: "4", nome: "Ana Souza Ramos", statusGeral: "ATIVO" },
  ];
  it("uma só → essa", () => expect(resolverPaciente("Bia", pacientes)).toEqual({ tipo: "UNICA", paciente: pacientes[2] }));
  it("sem acento e sem diferença de maiúscula", () => expect(resolverPaciente("bia lima", pacientes)).toMatchObject({ tipo: "UNICA" }));
  it("nenhuma → NENHUMA (\"Ana\" não casa com \"Anabela\")", () => {
    expect(resolverPaciente("Carla", pacientes)).toEqual({ tipo: "NENHUMA" });
    expect(resolverPaciente("Anabela", pacientes)).toEqual({ tipo: "NENHUMA" });
  });
  it("mais de uma → VARIAS, mesmo que só uma esteja ativa", () => {
    const r = resolverPaciente("Ana", pacientes);
    expect(r.tipo).toBe("VARIAS");
    if (r.tipo === "VARIAS") expect(r.pacientes.map((p) => p.id)).toEqual(["1", "2", "4"]);
  });
  it("nome completo exato desempata (\"Ana Souza\" × \"Ana Souza Ramos\")", () => {
    expect(resolverPaciente("Ana Souza", pacientes)).toEqual({ tipo: "UNICA", paciente: pacientes[0] });
  });
  it("pergunta qual, com a situação de quem não está ativa", () => {
    expect(textoQualPaciente("Ana", pacientes.filter((p) => p.nome.startsWith("Ana")))).toBe(
      'Encontrei mais de uma paciente com "Ana":\n• Ana Paula Lima (finalizada)\n• Ana Souza\n• Ana Souza Ramos\nQual delas? Responda com o nome completo.'
    );
  });
});

describe("próxima sessão da clínica", () => {
  it("a próxima a começar, com dia, hora e modalidade", () => {
    const r = respostaProximaSessao([sessao("b", "Bia Lima", 90, { ehOnline: false }), sessao("a", "Ana Souza", 30, { confirmada: true })], agora);
    expect(r).toBe("Próxima: Ana Souza, hoje (segunda-feira, 14/12) às 16h (online) ✅");
  });
  it("duas no mesmo horário: as duas", () => {
    const r = respostaProximaSessao([sessao("a", "Ana Souza", DIA), sessao("b", "Bia Lima", DIA, { ehOnline: false })], agora);
    expect(r).toBe("Próximas, amanhã (terça-feira, 15/12) às 15h30:\n• Ana Souza (online)\n• Bia Lima (presencial)");
  });
  it("sem nenhuma", () => expect(respostaProximaSessao([], agora)).toBe("Não há próxima sessão agendada."));
});

describe("agenda do dia", () => {
  const dia = em(0);
  const doDia = [
    sessao("c", "Carla Dias", 60, { status: "CANCELADA" }),
    sessao("a", "Ana Souza", -360, { status: "REALIZADA" }),
    sessao("x", "Xuxa Arquivada", 120, { arquivada: true }),
    sessao("m", "Marta Mentorada", 150, { mentoria: true }),
    sessao("b", "Bia Lima", 30, { ehOnline: false, confirmada: true }),
  ];
  it("em ordem, sem canceladas nem arquivadas", () => {
    expect(respostaAgendaDia({ dia, sessoes: doDia, agora, incluirCanceladas: false })).toBe(
      [
        "Hoje (segunda-feira, 14/12): 3 sessões",
        "• 9h30 — Ana Souza (online, realizada)",
        "• 16h — Bia Lima (presencial) ✅",
        "• 18h — Marta Mentorada (mentoria, online)",
      ].join("\n")
    );
  });
  it("com canceladas e arquivadas, quando pedirem", () => {
    const r = respostaAgendaDia({ dia, sessoes: doDia, agora, incluirCanceladas: true });
    expect(r).toContain("5 sessões");
    expect(r).toContain("• 16h30 — Carla Dias (online, cancelada)");
    expect(r).toContain("• 17h30 — Xuxa Arquivada (online, arquivada)");
  });
  it("dia vazio", () => {
    expect(respostaAgendaDia({ dia: em(2 * DIA), sessoes: [], agora, incluirCanceladas: false })).toBe("Quarta-feira, 16/12: nenhuma sessão.");
  });
});

describe("perguntas sobre uma paciente", () => {
  const sessoes = [
    sessao("velha", "Ana Souza", -7 * DIA, { status: "REALIZADA" }),
    sessao("cancelada", "Ana Souza", DIA, { status: "CANCELADA" }),
    sessao("prox", "Ana Souza", 2 * DIA + 30),
  ];

  it("próxima sessão: ignora cancelada e já realizada", () => {
    expect(proximaSessao(sessoes, agora)?.id).toBe("prox");
    expect(respostaSessaoPaciente({ nome: "Ana Souza", sessoes, agora, incluirCanceladas: false })).toBe(
      "Próxima sessão de Ana Souza: quarta-feira, 16/12 às 16h (online)"
    );
  });
  it("sessão em andamento conta como a próxima", () => {
    const r = respostaSessaoPaciente({ nome: "Ana Souza", sessoes: [sessao("agora", "Ana Souza", -10)], agora, incluirCanceladas: false });
    expect(r).toBe("Próxima sessão de Ana Souza: hoje (segunda-feira, 14/12) às 15h20 (online) — em andamento");
  });
  it("sem sessão agendada: diz a última", () => {
    expect(respostaSessaoPaciente({ nome: "Ana Souza", sessoes: [sessoes[0]], agora, incluirCanceladas: false })).toBe(
      "Ana Souza não tem sessão agendada. A última foi segunda-feira, 07/12 às 15h30."
    );
  });
  it("canceladas só quando pedirem", () => {
    const r = respostaSessaoPaciente({ nome: "Ana Souza", sessoes, agora, incluirCanceladas: true });
    expect(r).toContain("Canceladas/arquivadas");
    expect(r).toContain("amanhã (terça-feira, 15/12) às 15h30 (online, cancelada)");
  });

  it("online com link / sem link / presencial", () => {
    expect(respostaModalidadePaciente({ nome: "Ana Souza", sessoes, agora })).toBe(
      "A próxima sessão de Ana Souza (quarta-feira, 16/12 às 16h) é online. Link: https://meet.google.com/abc-defg-hij"
    );
    expect(respostaModalidadePaciente({ nome: "Ana", sessoes: [sessao("p", "Ana", 60, { linkMeet: null })], agora })).toContain(
      "é online, mas está sem link cadastrado"
    );
    expect(respostaModalidadePaciente({ nome: "Ana", sessoes: [sessao("p", "Ana", 60, { ehOnline: false })], agora })).toContain("é presencial");
  });

  it("confirmação: sim, não, enviada sem resposta, não enviada", () => {
    const s = (extra: Partial<SessaoConsulta>) => [sessao("p", "Ana", DIA, extra)];
    expect(respostaConfirmacaoPaciente({ nome: "Ana", sessoes: s({ confirmada: true }), agora })).toBe(
      "Sim ✅ Ana confirmou a sessão de amanhã (terça-feira, 15/12) às 15h30."
    );
    expect(respostaConfirmacaoPaciente({ nome: "Ana", sessoes: s({ confirmacaoResposta: "NAO" }), agora })).toContain("precisa remarcar");
    expect(respostaConfirmacaoPaciente({ nome: "Ana", sessoes: s({ confirmacaoEnviadaEm: em(-60) }), agora })).toBe(
      "Ainda não. A confirmação da sessão de amanhã (terça-feira, 15/12) às 15h30 foi enviada hoje (segunda-feira, 14/12) às 14h30 e Ana não respondeu."
    );
    expect(respostaConfirmacaoPaciente({ nome: "Ana", sessoes: s({}), agora })).toContain("a confirmação ainda não foi enviada");
    expect(respostaConfirmacaoPaciente({ nome: "Ana", sessoes: [], agora })).toBe("Ana não tem sessão agendada.");
  });

  it("pacote: sessões e validade", () => {
    const pacote = { tipo: "Trimestral", feitas: 5, total: 12, restantes: 7, validaAte: new Date("2027-03-10T15:00:00Z"), ativo: true };
    expect(respostaPacotePaciente({ nome: "Ana Souza", pacote, agora })).toBe(
      "Ana Souza — pacote Trimestral: 5 de 12 sessões feitas, faltam 7 sessões. Validade até 10/03/2027."
    );
    expect(respostaPacotePaciente({ nome: "Ana", pacote: { ...pacote, restantes: 1, validaAte: em(-DIA) }, agora })).toContain(
      "falta 1 sessão. Validade vencida em 13/12/2026."
    );
    expect(respostaPacotePaciente({ nome: "Ana", pacote: { ...pacote, validaAte: null, ativo: false }, agora })).toContain("(encerrado)");
    expect(respostaPacotePaciente({ nome: "Ana", pacote: null, agora })).toBe("Ana não tem pacote cadastrado.");
  });
});

describe("somente leitura", () => {
  it("o código das consultas só lê o banco (nenhum create/update/delete/upsert/$executeRaw)", () => {
    const fonte = readFileSync(path.join(process.cwd(), "src/lib/ia/consultaEquipe.ts"), "utf8");
    expect(fonte).toMatch(/prisma\.\w+\.findMany/);
    expect(fonte).not.toMatch(/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|\$executeRaw|\$queryRaw|\$transaction/);
  });
});

describe("pedido de ação", () => {
  it("texto fixo", () => expect(TEXTO_PEDIDO_ACAO).toBe("Isso eu ainda não consigo fazer por aqui, o Israel vai cuidar."));
  it("aviso à equipe no formato do modelo aviso_equipe_atendimento", () => {
    expect(parametrosModeloAviso(textoAvisoPedidoAcao("5511974947233", "cancela a sessão da Ana"))).toEqual([
      "equipe",
      "5511974947233",
      "Pedido da equipe pelo WhatsApp do consultório | Pedido: cancela a sessão da Ana",
    ]);
  });
  it("só agenda do dia e próxima sessão não pedem paciente", () => {
    expect(consultaPorPaciente("AGENDA_DIA")).toBe(false);
    expect(consultaPorPaciente("PROXIMA_SESSAO")).toBe(false);
    expect(consultaPorPaciente("PACOTE_PACIENTE")).toBe(true);
  });
});
