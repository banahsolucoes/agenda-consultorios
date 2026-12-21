import { describe, expect, it } from "vitest";
import {
  LIMITE_TITULO_BOTAO,
  TEXTO_JANELA_FECHADA,
  TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL,
  TIPOS_PEDIDO_CONFIRMACAO,
  TEXTO_POLITICA_ATENDIMENTO,
  estadoConfirmacaoIndividual,
  perguntaPopupConfirmacaoIndividual,
  textoConfirmacaoIndividual,
  traduzirErroEnvioIndividual,
  TEXTO_VALIDADE_PACOTE,
  classificarRespostaDigitada,
  confirmacaoDiaAtiva,
  decidirClassificacao,
  decidirRespostaConfirmacao,
  formatarDataConfirmacaoDia,
  formatarHoraConfirmacaoDia,
  formatarHorarioLimite,
  lerPayloadConfirmacaoDia,
  mensagensRespostaSim,
  motivoForaConfirmacaoDia,
  parametrosModeloConfirmacaoDia,
  payloadsBotoesConfirmacaoDia,
  respostaPeloTextoDoBotao,
  textoModeloConfirmacaoDia,
  textoCitaOutraDataOuHorario,
  textoReagendamentoPergunta,
} from "./confirmacaoDia";

const sexta1430 = new Date("2026-11-27T17:30:00Z"); // 27/11 14:30 em SP
const segunda15h = new Date("2026-11-30T18:00:00Z"); // 30/11 15:00 em SP

describe("formatos", () => {
  it("{{2}} = dd/mm (dia da semana), sem asteriscos", () => {
    expect(formatarDataConfirmacaoDia(sexta1430)).toBe("27/11 (sexta-feira)");
    expect(formatarDataConfirmacaoDia(segunda15h)).toBe("30/11 (segunda-feira)");
  });

  it("{{2}} usa o calendário de SP (23h30 de SP já é o dia seguinte em UTC)", () => {
    expect(formatarDataConfirmacaoDia(new Date("2026-11-28T02:30:00Z"))).toBe("27/11 (sexta-feira)");
  });

  it("{{3}} = 14h30 / 15h / 8h05", () => {
    expect(formatarHoraConfirmacaoDia(sexta1430)).toBe("14h30");
    expect(formatarHoraConfirmacaoDia(segunda15h)).toBe("15h");
    expect(formatarHoraConfirmacaoDia(new Date("2026-11-30T11:05:00Z"))).toBe("8h05");
  });

  it("{{4}} = horário limite 17:00 → 17h, 17:30 → 17h30, inválido → null", () => {
    expect(formatarHorarioLimite("17:00")).toBe("17h");
    expect(formatarHorarioLimite("17:30")).toBe("17h30");
    expect(formatarHorarioLimite("09:00")).toBe("9h");
    expect(formatarHorarioLimite("17h")).toBeNull();
    expect(formatarHorarioLimite("")).toBeNull();
  });
});

describe("textos", () => {
  it("modelo preenchido bate com o corpo aprovado", () => {
    const params = parametrosModeloConfirmacaoDia({ primeiroNome: "Ana", data: "28/11 (sexta-feira)", hora: "14h30", limite: "17h" });
    expect(params).toEqual(["Ana", "28/11 (sexta-feira)", "14h30", "17h"]);
    expect(textoModeloConfirmacaoDia(params)).toBe(
      "Oiê, Ana! Tudo bem? 🌸\n\nEstamos passando para confirmar a sua sessão com a Dra. Pâmela Rachid no dia *28/11 (sexta-feira)*, às *14h30*. 🗓\n\nPodemos confirmar? ✅\n\n⚠️ *Importante:* se não houver confirmação até hoje, às *17h*, o horário será liberado para outro paciente."
    );
  });

  it("valor com $ não quebra a substituição", () => {
    expect(textoModeloConfirmacaoDia(["$&", "d", "h", "l"])).toContain("Oiê, $&!");
  });

  it("SIM: 3 mensagens na ordem (confirmada, política, validade)", () => {
    const msgs = mensagensRespostaSim("28/11 (sexta-feira)", "14h30");
    expect(msgs[0]).toBe("Sessão confirmada! 💜 Te esperamos no dia 28/11 (sexta-feira), às 14h30.");
    expect(msgs[1]).toBe(TEXTO_POLITICA_ATENDIMENTO);
    expect(msgs[2]).toBe(TEXTO_VALIDADE_PACOTE);
    expect(TEXTO_POLITICA_ATENDIMENTO.startsWith("📍 *Política de Atendimento*\n\n1. Confirmação e Cancelamento")).toBe(true);
    expect(TEXTO_POLITICA_ATENDIMENTO.endsWith("Ao confirmar a sessão, você declara estar ciente destas orientações. 💬")).toBe(true);
    expect(TEXTO_VALIDADE_PACOTE.startsWith("⏳ *Validade do seu pacote de sessões*")).toBe(true);
    expect(TEXTO_VALIDADE_PACOTE.endsWith("encaixarmos dentro do prazo 😊")).toBe(true);
  });

  it("reagendamento: 1ª fala com o primeiro nome", () => {
    expect(textoReagendamentoPergunta("Ana")).toBe(
      "Sem problemas, Ana! 😊 Quais dias e períodos (manhã ou tarde) ficam melhores para você? Lembrando que atendemos de segunda a quinta-feira, das 8h às 18h."
    );
  });
});

describe("trava", () => {
  it("só 'true' liga", () => {
    expect(confirmacaoDiaAtiva({})).toBe(false);
    expect(confirmacaoDiaAtiva({ WHATSAPP_CONFIRMACAO_DIA_ATIVA: "1" })).toBe(false);
    expect(confirmacaoDiaAtiva({ WHATSAPP_CONFIRMACAO_DIA_ATIVA: "true" })).toBe(true);
  });
});

describe("motivoForaConfirmacaoDia (critério da prévia)", () => {
  const ok = {
    status: "AGENDADA",
    confirmada: false,
    arquivada: false,
    pacienteId: "p1",
    confirmacaoDiaEnviadaEm: null,
    telefonePaciente: "(11) 98765-4321",
  };

  it("elegível → null", () => {
    expect(motivoForaConfirmacaoDia(ok)).toBeNull();
  });

  it.each([
    [{ pacienteId: null }, "mentoria (sem paciente)"],
    [{ status: "CANCELADA" }, "cancelada"],
    [{ status: "REAGENDADA" }, "status REAGENDADA"],
    [{ status: "REALIZADA" }, "status REALIZADA"],
    [{ arquivada: true }, "arquivada"],
    [{ confirmada: true }, "já confirmada"],
    [{ confirmacaoDiaEnviadaEm: new Date() }, "já recebeu confirmação"],
    [{ telefonePaciente: null }, "sem telefone"],
    [{ telefonePaciente: "  " }, "sem telefone"],
    [{ telefonePaciente: "123" }, "telefone inválido"],
  ])("%o → %s", (mudanca, motivo) => {
    expect(motivoForaConfirmacaoDia({ ...ok, ...mudanca })).toBe(motivo);
  });
});

describe("casamento da resposta", () => {
  it("payload dos botões: SIM no índice 0, NÃO no 1, ida e volta", () => {
    const [sim, nao] = payloadsBotoesConfirmacaoDia("ag-123");
    expect(lerPayloadConfirmacaoDia(sim)).toEqual({ resposta: "SIM", agendamentoId: "ag-123" });
    expect(lerPayloadConfirmacaoDia(nao)).toEqual({ resposta: "NAO", agendamentoId: "ag-123" });
    expect(lerPayloadConfirmacaoDia("SIM")).toBeNull();
    expect(lerPayloadConfirmacaoDia(null)).toBeNull();
  });

  it("texto do botão sem payload nosso", () => {
    expect(respostaPeloTextoDoBotao("SIM")).toBe("SIM");
    expect(respostaPeloTextoDoBotao("NÃO")).toBe("NAO");
    // Botões do confirmacao_sessao_dia_v2.
    expect(respostaPeloTextoDoBotao("SIM, confirmo")).toBe("SIM");
    expect(respostaPeloTextoDoBotao("NÃO, preciso remarcar")).toBe("NAO");
    expect(respostaPeloTextoDoBotao("Talvez")).toBeNull();
  });

  it.each([
    ["sim", "SIM"],
    ["Sim!", "SIM"],
    ["SIM.", "SIM"],
    ["Confirmo", "SIM"],
    ["pode ser", "SIM"],
    ["Pode confirmar 😊", "SIM"],
    ["👍", "SIM"],
    ["👍👍", "SIM"],
    ["não", "NAO"],
    ["Nao", "NAO"],
    ["não posso", "NAO"],
    ["Remarcar", "NAO"],
    ["preciso remarcar", "NAO"],
  ])("digitado %s → %s", (texto, esperado) => {
    expect(classificarRespostaDigitada(texto)).toBe(esperado);
  });

  it.each(["sim, mas posso mudar o horário?", "qual horário mesmo?", "ok", "", "não sei"])(
    "digitado %j → não reconhecido",
    (texto) => {
      expect(classificarRespostaDigitada(texto)).toBeNull();
    }
  );
});

describe("decidirRespostaConfirmacao", () => {
  const agora = new Date("2026-11-27T12:00:00Z");
  const ag = {
    status: "AGENDADA",
    arquivada: false,
    inicio: new Date("2026-11-28T17:30:00Z"),
    confirmacaoDiaEnviadaEm: new Date("2026-11-27T11:00:00Z"),
    confirmacaoDiaResposta: null,
  };

  it("pendente: SIM confirma, NÃO reagenda", () => {
    expect(decidirRespostaConfirmacao(ag, "SIM", agora)).toEqual({ acao: "confirmar" });
    expect(decidirRespostaConfirmacao(ag, "NAO", agora)).toEqual({ acao: "reagendar" });
  });

  it("SIM duplicado → ignora (não reenvia nada)", () => {
    expect(decidirRespostaConfirmacao({ ...ag, confirmacaoDiaResposta: "SIM" }, "SIM", agora)).toEqual({ acao: "ignorar" });
  });

  it("NÃO duplicado → ignora", () => {
    expect(decidirRespostaConfirmacao({ ...ag, confirmacaoDiaResposta: "NAO" }, "NAO", agora)).toEqual({ acao: "ignorar" });
  });

  it("mudou a resposta → avisa a equipe", () => {
    expect(decidirRespostaConfirmacao({ ...ag, confirmacaoDiaResposta: "SIM" }, "NAO", agora).acao).toBe("notificar");
  });

  it("início mudou depois do envio (EnviadaEm zerado) → avisa, não confirma", () => {
    const d = decidirRespostaConfirmacao({ ...ag, confirmacaoDiaEnviadaEm: null }, "SIM", agora);
    expect(d).toEqual({ acao: "notificar", motivo: "o horário da sessão mudou depois do envio da confirmação" });
  });

  it("resposta a um modelo antigo (reenviado após mudar o horário) → avisa", () => {
    expect(decidirRespostaConfirmacao(ag, "SIM", agora, false).acao).toBe("notificar");
  });

  it("sessão cancelada, arquivada ou já passada → avisa", () => {
    expect(decidirRespostaConfirmacao({ ...ag, status: "CANCELADA" }, "SIM", agora).acao).toBe("notificar");
    expect(decidirRespostaConfirmacao({ ...ag, arquivada: true }, "SIM", agora).acao).toBe("notificar");
    expect(decidirRespostaConfirmacao(ag, "SIM", new Date("2026-11-28T18:00:00Z")).acao).toBe("notificar");
  });
});

describe("trava de data/horário depois da IA", () => {
  const quarta1615 = new Date("2099-12-02T19:15:00Z"); // 02/12 (quarta) 16:15 em SP

  it("mesma data e horário, em vários formatos → não é diferente", () => {
    expect(textoCitaOutraDataOuHorario("Olá bom dia Tudo bem?? Pode ser sim dia 2 às 16:15", quarta1615)).toBe(false);
    expect(textoCitaOutraDataOuHorario("confirmo 02/12 16h15", quarta1615)).toBe(false);
    expect(textoCitaOutraDataOuHorario("quarta-feira tá ótimo, às 16", quarta1615)).toBe(false);
    expect(textoCitaOutraDataOuHorario("confirmadíssimo, obrigada!", quarta1615)).toBe(false);
  });

  it("outro horário, dia, data ou dia da semana → diferente", () => {
    expect(textoCitaOutraDataOuHorario("sim, mas pode ser às 17h?", quarta1615)).toBe(true);
    expect(textoCitaOutraDataOuHorario("pode ser 16:30", quarta1615)).toBe(true);
    expect(textoCitaOutraDataOuHorario("pode ser sim dia 3", quarta1615)).toBe(true);
    expect(textoCitaOutraDataOuHorario("sim, 03/12", quarta1615)).toBe(true);
    expect(textoCitaOutraDataOuHorario("pode ser na quinta", quarta1615)).toBe(true);
    expect(textoCitaOutraDataOuHorario("sim às 15", quarta1615)).toBe(true);
  });

  it("palavras com 'h' depois de número não viram horário", () => {
    expect(textoCitaOutraDataOuHorario("sim dia 2 hoje confirmo", quarta1615)).toBe(false);
  });
});

describe("decidirClassificacao", () => {
  const inicio = new Date("2099-12-02T19:15:00Z");

  it("SIM/NÃO com confiança alta → responde", () => {
    expect(decidirClassificacao({ intencao: "SIM", confianca: "alta" }, "Pode ser sim dia 2 às 16:15", inicio)).toEqual({
      acao: "responder",
      resposta: "SIM",
    });
    expect(decidirClassificacao({ intencao: "NAO", confianca: "alta" }, "posso trocar pra quinta?", inicio)).toEqual({
      acao: "responder",
      resposta: "NAO",
    });
  });

  it("OUTRO, confiança baixa ou IA indisponível → equipe", () => {
    expect(decidirClassificacao({ intencao: "OUTRO", confianca: "alta" }, "qual o endereço?", inicio).acao).toBe("notificar");
    expect(decidirClassificacao({ intencao: "SIM", confianca: "baixa" }, "acho que sim", inicio).acao).toBe("notificar");
    expect(decidirClassificacao(null, "sim", inicio)).toEqual({
      acao: "notificar",
      motivo: "resposta digitada não reconhecida (IA indisponível)",
    });
  });

  it("SIM que cita outro horário → equipe (mesmo com confiança alta)", () => {
    expect(decidirClassificacao({ intencao: "SIM", confianca: "alta" }, "sim, mas pode ser às 17h?", inicio)).toEqual({
      acao: "notificar",
      motivo: "resposta cita data ou horário diferente da sessão",
    });
  });

  it("NÃO que cita outro dia continua NÃO (é o pedido de remarcar)", () => {
    expect(decidirClassificacao({ intencao: "NAO", confianca: "alta" }, "não vou conseguir, posso trocar pra quinta?", inicio).acao).toBe(
      "responder"
    );
  });
});

describe("confirmação individual (1º botão do cartão)", () => {
  const inicio = new Date("2099-11-27T17:30:00Z"); // sexta 27/11 14h30 em SP
  const agora = new Date("2099-11-26T15:00:00Z");
  const base = {
    status: "AGENDADA",
    confirmada: false,
    arquivada: false,
    pacienteId: "p1" as string | null,
    telefonePaciente: "(11) 98765-4321",
    inicio,
    confirmacaoDiaEnviadaEm: null as Date | null,
    confirmacaoDiaResposta: null as string | null,
    ativa: true,
    erroCanal: null as string | null,
    agora,
  };
  const com = (m: Partial<typeof base>) => estadoConfirmacaoIndividual({ ...base, ...m });

  it("texto com primeiro nome, data (dia da semana) e hora no formato 14h30", () => {
    expect(textoConfirmacaoIndividual("Ana", formatarDataConfirmacaoDia(inicio), formatarHoraConfirmacaoDia(inicio))).toBe(
      "Oiê, Ana! 🌸\nPara deixarmos tudo certinho, podemos confirmar a sua sessão com a Dra. Pâmela Rachid no dia *27/11 (sexta-feira)*, às *14h30*? 🗓"
    );
    expect(textoConfirmacaoIndividual("Ana", "x", formatarHoraConfirmacaoDia(new Date("2099-12-01T18:00:00Z")))).toContain("às *15h*?");
  });

  it("botões: títulos dentro do limite da Meta e ids iguais aos payloads do modelo", () => {
    expect(TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL).toEqual(["SIM, confirmo", "Preciso remarcar"]);
    for (const t of TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL) expect(t.length).toBeLessThanOrEqual(LIMITE_TITULO_BOTAO);
    expect("NÃO, preciso remarcar".length).toBeGreaterThan(LIMITE_TITULO_BOTAO);
    expect(payloadsBotoesConfirmacaoDia("ag1")).toEqual(["CONFDIA:SIM:ag1", "CONFDIA:NAO:ag1"]);
    expect(lerPayloadConfirmacaoDia("CONFDIA:NAO:ag1")).toEqual({ resposta: "NAO", agendamentoId: "ag1" });
    // Título do botão NÃO digitado também é NÃO (lista fechada).
    expect(classificarRespostaDigitada("Preciso remarcar")).toBe("NAO");
    expect(TIPOS_PEDIDO_CONFIRMACAO).toEqual(["confirmacao_sessao_dia", "confirmacao_sessao_individual"]);
  });

  it("pergunta do popup", () => {
    expect(perguntaPopupConfirmacaoIndividual("Ana Souza", inicio)).toBe(
      "Enviar confirmação pelo WhatsApp do consultório para Ana Souza — sexta-feira 27/11 às 14:30?"
    );
  });

  it("elegibilidade", () => {
    expect(com({})).toEqual({ estado: "elegivel" });
    expect(com({ confirmada: true })).toEqual({ estado: "confirmada" });
    expect(com({ confirmacaoDiaResposta: "SIM" })).toEqual({ estado: "confirmada" });
    expect(com({ pacienteId: null })).toEqual({ estado: "inelegivel", motivo: "mentoria (sem paciente)" });
    expect(com({ status: "CANCELADA" })).toEqual({ estado: "inelegivel", motivo: "sessão cancelada" });
    expect(com({ status: "REAGENDADA" })).toEqual({ estado: "inelegivel", motivo: "sessão com status REAGENDADA" });
    expect(com({ arquivada: true })).toEqual({ estado: "inelegivel", motivo: "sessão arquivada" });
    expect(com({ agora: inicio })).toEqual({ estado: "inelegivel", motivo: "a sessão já começou" });
    expect(com({ telefonePaciente: " " })).toEqual({ estado: "inelegivel", motivo: "paciente sem telefone" });
    expect(com({ telefonePaciente: "123" })).toEqual({ estado: "inelegivel", motivo: "telefone do paciente inválido" });
    expect(com({ ativa: false })).toEqual({ estado: "inelegivel", motivo: "envio desligado (WHATSAPP_CONFIRMACAO_DIA_ATIVA)" });
    expect(com({ erroCanal: "canal do consultório inativo" })).toEqual({ estado: "inelegivel", motivo: "canal do consultório inativo" });
    expect(com({ confirmacaoDiaResposta: "NAO", confirmacaoDiaEnviadaEm: agora })).toEqual({
      estado: "inelegivel",
      motivo: "o paciente já respondeu NÃO à confirmação",
    });
  });

  it("já enviada (lote ou individual) e sem resposta → aguardando, com a data do envio", () => {
    const enviadaEm = new Date("2099-11-26T12:00:00Z");
    expect(com({ confirmacaoDiaEnviadaEm: enviadaEm })).toEqual({ estado: "aguardando", enviadaEm });
  });

  it("erros da Meta traduzidos", () => {
    expect(traduzirErroEnvioIndividual("Re-engagement message")).toBe(TEXTO_JANELA_FECHADA);
    expect(traduzirErroEnvioIndividual("(#131026) Message undeliverable")).toContain("não ter WhatsApp");
    expect(traduzirErroEnvioIndividual("Invalid parameter")).toBe("Falha no envio pelo WhatsApp: Invalid parameter.");
  });
});

import {
  TEMPLATE_CONFIRMACAO_DIA_V2,
  calcularPrazoConfirmacao,
  modeloConfirmacaoDiaV2Ativo,
} from "./confirmacaoDia";

describe("prazo da confirmação (modelo v2, fuso de SP = UTC-3)", () => {
  const prazo = (envio: string, inicio: string, horarioLimite = "17:00") =>
    calcularPrazoConfirmacao({ envio: new Date(envio), inicioSessao: new Date(inicio), horarioLimite });
  const sessao2112 = "2026-12-21T18:15:00Z"; // 21/12, 15h15 em SP

  it("manhã (antes das 12h) → hoje, às 17h", () => {
    expect(prazo("2026-12-16T13:00:00Z", sessao2112)).toEqual({ prazo: new Date("2026-12-16T20:00:00Z"), texto: "hoje, às 17h" });
    expect(prazo("2026-12-16T14:59:00Z", sessao2112)?.texto).toBe("hoje, às 17h"); // 11h59
  });

  it("a partir das 12h → amanhã (dd/mm), às 17h (caso da Michele: 16/12 às 18h28)", () => {
    expect(prazo("2026-12-16T15:00:00Z", sessao2112)?.texto).toBe("amanhã (17/12), às 17h"); // 12h00
    expect(prazo("2026-12-16T21:28:00Z", sessao2112)).toEqual({
      prazo: new Date("2026-12-17T20:00:00Z"),
      texto: "amanhã (17/12), às 17h",
    });
  });

  it("sessão antes do prazo → 2h antes da sessão", () => {
    // Manhã, sessão hoje às 15h → hoje às 13h; às 15h15 → 13h15.
    expect(prazo("2026-12-16T12:00:00Z", "2026-12-16T18:00:00Z")?.texto).toBe("hoje, às 13h");
    expect(prazo("2026-12-16T12:00:00Z", "2026-12-16T18:15:00Z")?.texto).toBe("hoje, às 13h15");
    // Tarde, sessão amanhã às 9h → amanhã às 7h.
    expect(prazo("2026-12-16T18:00:00Z", "2026-12-17T12:00:00Z")).toEqual({
      prazo: new Date("2026-12-17T10:00:00Z"),
      texto: "amanhã (17/12), às 7h",
    });
    // Sessão amanhã às 19h (depois das 17h): fica o horário limite.
    expect(prazo("2026-12-16T18:00:00Z", "2026-12-17T22:00:00Z")?.texto).toBe("amanhã (17/12), às 17h");
  });

  it("2h antes já passou → o próprio início da sessão (nunca um prazo vencido)", () => {
    // 14h, sessão às 15h: 13h já passou.
    expect(prazo("2026-12-16T17:00:00Z", "2026-12-16T18:00:00Z")?.texto).toBe("hoje, às 15h");
  });

  it("virada de dia, de mês e de ano", () => {
    // 23h30 de 16/12 em SP já é 17/12 em UTC: "amanhã" continua sendo 17/12.
    expect(prazo("2026-12-17T02:30:00Z", sessao2112)?.texto).toBe("amanhã (17/12), às 17h");
    // 22h, sessão à 1h de amanhã → 23h de hoje.
    expect(prazo("2026-12-17T01:00:00Z", "2026-12-17T04:00:00Z")?.texto).toBe("hoje, às 23h");
    // 23h30, sessão às 0h30 de amanhã → 22h30 já passou → início da sessão.
    expect(prazo("2026-12-17T02:30:00Z", "2026-12-17T03:30:00Z")?.texto).toBe("amanhã (17/12), às 0h30");
    // Madrugada (1h de SP) conta como manhã: hoje é 17/12.
    expect(prazo("2026-12-17T04:00:00Z", sessao2112)?.texto).toBe("hoje, às 17h");
    expect(prazo("2026-12-31T18:00:00Z", "2027-01-05T13:00:00Z")?.texto).toBe("amanhã (01/01), às 17h");
    expect(prazo("2026-11-30T18:00:00Z", "2026-12-05T13:00:00Z")?.texto).toBe("amanhã (01/12), às 17h");
  });

  it("usa o horário limite da clínica; valor inválido → null", () => {
    expect(prazo("2026-12-16T13:00:00Z", sessao2112, "17:30")?.texto).toBe("hoje, às 17h30");
    expect(prazo("2026-12-16T13:00:00Z", sessao2112, "17h")).toBeNull();
  });

  it("modelo v2: corpo com o prazo inteiro em {{4}} e a linha dos botões; flag desligada por padrão", () => {
    expect(TEMPLATE_CONFIRMACAO_DIA_V2).toBe("confirmacao_sessao_dia_v2");
    expect(modeloConfirmacaoDiaV2Ativo({})).toBe(false);
    expect(modeloConfirmacaoDiaV2Ativo({ WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO: "true" })).toBe(true);
    const params = parametrosModeloConfirmacaoDia({ primeiroNome: "Ana", data: "21/12 (segunda-feira)", hora: "15h15", limite: "amanhã (17/12), às 17h" });
    expect(textoModeloConfirmacaoDia(params, true)).toBe(
      "Oiê, Ana! Tudo bem? 🌸\n\nEstamos passando para confirmar a sua sessão com a Dra. Pâmela Rachid no dia *21/12 (segunda-feira)*, às *15h15*. 🗓\n\nPodemos confirmar? ✅\n\n⚠️ *Importante:* se não houver confirmação até *amanhã (17/12), às 17h*, o horário será liberado para outro paciente.\n\n👇 Toque em uma das opções abaixo para responder."
    );
    // Modelo antigo (confirmacao_sessao_dia) continua com o {{4}} depois de "hoje, às".
    expect(textoModeloConfirmacaoDia(params)).toContain("se não houver confirmação até hoje, às *amanhã");
  });
});
