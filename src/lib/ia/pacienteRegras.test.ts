import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FRASE_ENCAMINHAR,
  aplicarTravasPaciente,
  decidirModoPaciente,
  handoffPendente,
  iaPacienteHabilitada,
  montarContextoPaciente,
  motivoNaoResponderPaciente,
  normalizarSaidaPaciente,
  somenteTestePaciente,
  type SaidaPaciente,
} from "./pacienteRegras";

const lerPrompt = (nome: string) => readFileSync(path.join(process.cwd(), "src/lib/whatsapp/prompts", nome), "utf-8");
const h = (iso: string) => new Date(iso);

describe("flags do modo paciente", () => {
  it("WHATSAPP_IA_PACIENTE_ATIVA: padrão desligada; kill switch geral vale", () => {
    expect(iaPacienteHabilitada({})).toBe(false);
    expect(iaPacienteHabilitada({ WHATSAPP_IA_PACIENTE_ATIVA: "true" })).toBe(true);
    expect(iaPacienteHabilitada({ WHATSAPP_IA_PACIENTE_ATIVA: "true", WHATSAPP_IA_ATIVA: "false" })).toBe(false);
  });

  it("WHATSAPP_IA_PACIENTE_SOMENTE_TESTE: padrão true, só \"false\" libera", () => {
    expect(somenteTestePaciente({})).toBe(true);
    expect(somenteTestePaciente({ WHATSAPP_IA_PACIENTE_SOMENTE_TESTE: "true" })).toBe(true);
    expect(somenteTestePaciente({ WHATSAPP_IA_PACIENTE_SOMENTE_TESTE: "false" })).toBe(false);
  });
});

describe("decidirModoPaciente", () => {
  const base = { pacienteAtivo: true, iaHabilitada: true, somenteTeste: false, ehNumeroTeste: false };
  it("paciente ativo com a IA ligada → modo paciente", () => {
    expect(decidirModoPaciente(base)).toBe("PACIENTE");
  });
  it("número de teste que é paciente ativo vai para o modo paciente (não para o lead)", () => {
    expect(decidirModoPaciente({ ...base, somenteTeste: true, ehNumeroTeste: true })).toBe("PACIENTE");
  });
  it("somente teste: paciente comum fica no fluxo atual (sem resposta)", () => {
    expect(decidirModoPaciente({ ...base, somenteTeste: true })).toBe("FLUXO_ATUAL");
  });
  it("IA desligada ou paciente não ativo (cancelado/finalizado) → fluxo atual", () => {
    expect(decidirModoPaciente({ ...base, iaHabilitada: false })).toBe("FLUXO_ATUAL");
    expect(decidirModoPaciente({ ...base, pacienteAtivo: false, ehNumeroTeste: true })).toBe("FLUXO_ATUAL");
  });
});

describe("quando a IA paciente fica calada", () => {
  const ok = { iaHabilitada: true, mensagemId: "m2", ultimaEntradaId: "m2", humanoRecente: false, handoffPendente: false, janelaAberta: true };
  it("responde no caso normal", () => expect(motivoNaoResponderPaciente(ok)).toBeNull());
  it("equipe escreveu nas últimas 24h", () => expect(motivoNaoResponderPaciente({ ...ok, humanoRecente: true })).toBe("humano_recente"));
  it("encaminhamento pendente", () => expect(motivoNaoResponderPaciente({ ...ok, handoffPendente: true })).toBe("aguardando_equipe"));
  it("rajada, IA desligada e janela fechada", () => {
    expect(motivoNaoResponderPaciente({ ...ok, ultimaEntradaId: "m3" })).toBe("rajada");
    expect(motivoNaoResponderPaciente({ ...ok, iaHabilitada: false })).toBe("ia_desligada");
    expect(motivoNaoResponderPaciente({ ...ok, janelaAberta: false })).toBe("janela_fechada");
  });

  it("aguardando_humano deixado pelo eco do celular (antigo) não bloqueia", () => {
    const msgs = [
      { direcao: "saida", respondidaPorIa: false, tipo: "text", criadoEm: h("2026-12-01T10:00:00Z") },
      { direcao: "entrada", criadoEm: h("2026-12-05T10:00:00Z") },
    ];
    expect(handoffPendente("aguardando_humano", msgs)).toBe(false);
  });

  it("IA encaminhou e a equipe ainda não respondeu → pendente", () => {
    const msgs = [
      { direcao: "entrada", criadoEm: h("2026-12-05T10:00:00Z") },
      { direcao: "saida", respondidaPorIa: true, tipo: "livre", criadoEm: h("2026-12-05T10:01:00Z") },
      { direcao: "entrada", criadoEm: h("2026-12-05T10:05:00Z") },
    ];
    expect(handoffPendente("aguardando_humano", msgs)).toBe(true);
    expect(handoffPendente("aberta", msgs)).toBe(false);
  });

  it("equipe respondeu depois do encaminhamento → não está mais pendente", () => {
    const msgs = [
      { direcao: "saida", respondidaPorIa: true, tipo: "livre", criadoEm: h("2026-12-05T10:01:00Z") },
      { direcao: "saida", respondidaPorIa: false, tipo: "text", criadoEm: h("2026-12-05T11:00:00Z") },
    ];
    expect(handoffPendente("aguardando_humano", msgs)).toBe(false);
  });

  it("mensagem automática (aviso de 30 min, confirmação) não conta como resposta da equipe", () => {
    const msgs = [
      { direcao: "saida", respondidaPorIa: true, tipo: "livre", criadoEm: h("2026-12-05T10:01:00Z") },
      { direcao: "saida", respondidaPorIa: false, tipo: "confirmacao_dia_sim", criadoEm: h("2026-12-05T11:00:00Z") },
    ];
    expect(handoffPendente("aguardando_humano", msgs)).toBe(true);
  });
});

describe("bloco de dados do paciente", () => {
  const agora = h("2026-12-16T13:00:00Z"); // 10h em SP, quarta
  it("próxima sessão hoje, online, com link, e pacote com sessões que faltam", () => {
    const txt = montarContextoPaciente({
      agora,
      nome: "Roseane Mendes",
      proximaSessao: { inicio: h("2026-12-16T15:00:00Z"), ehOnline: true, linkMeet: "https://meet.google.com/abc-defg-hij" },
      pacote: { tipo: "Trimestral", feitas: 5, total: 12, restantes: 7, validaAte: h("2027-01-20T12:00:00Z"), ativo: true },
    });
    expect(txt).toContain("Nome: Roseane Mendes");
    expect(txt).toContain("Próxima sessão: 16/12 (quarta-feira), às 12h");
    expect(txt).toContain("A próxima sessão é hoje: sim");
    expect(txt).toContain("Modalidade: online");
    expect(txt).toContain("https://meet.google.com/abc-defg-hij");
    expect(txt).toContain("Sessões feitas: 5 de 12");
    expect(txt).toContain("Sessões que faltam: 7");
    expect(txt).toContain("Validade do pacote: até 20/01/2027");
  });

  it("sem link, sem sessão e sem pacote: diz que não há (a IA encaminha)", () => {
    const comSessao = montarContextoPaciente({
      agora,
      nome: "Ana",
      proximaSessao: { inicio: h("2026-12-18T15:00:00Z"), ehOnline: false, linkMeet: null },
      pacote: null,
    });
    expect(comSessao).toContain("A próxima sessão é hoje: não");
    expect(comSessao).toContain("Modalidade: presencial");
    expect(comSessao).toContain("Link do Google Meet: ainda não cadastrado");
    expect(comSessao).toContain("Pacote: nenhum pacote no sistema");
    expect(montarContextoPaciente({ agora, nome: "Ana", proximaSessao: null, pacote: null })).toContain(
      "nenhuma sessão marcada no sistema"
    );
  });
});

describe("normalizarSaidaPaciente", () => {
  it("valida, apara e limita a 3 mensagens; vazia = não responder", () => {
    expect(normalizarSaidaPaciente('{"mensagens":[" a ","","b","c","d"],"passarParaHumano":null}')).toEqual({
      mensagens: ["a", "b", "c"],
      passarParaHumano: null,
    });
    expect(normalizarSaidaPaciente({ mensagens: [], passarParaHumano: null })).toEqual({ mensagens: [], passarParaHumano: null });
  });
  it("estrutura inválida → null", () => {
    expect(normalizarSaidaPaciente("{")).toBeNull();
    expect(normalizarSaidaPaciente({ mensagens: [1], passarParaHumano: null })).toBeNull();
    expect(normalizarSaidaPaciente({ mensagens: [], passarParaHumano: { x: 1 } })).toBeNull();
  });
});

describe("travas do modo paciente", () => {
  const s = (mensagens: string[], resumo: string | null = null): SaidaPaciente => ({
    mensagens,
    passarParaHumano: resumo ? { resumo } : null,
  });

  it("resposta normal passa sem mudança", () => {
    const entrada = s(["Sua próxima sessão é quarta, 16/12, às 12h. Aqui está o link: https://meet.google.com/x"]);
    expect(aplicarTravasPaciente(entrada)).toEqual({ saida: entrada, motivo: null });
  });

  it("nunca fala preço: bloqueia e encaminha", () => {
    for (const texto of ["O pacote trimestral sai por R$ 4.800", "A renovação fica 400 reais"]) {
      const r = aplicarTravasPaciente(s([texto]));
      expect(r.motivo).toBe("citou valor");
      expect(r.saida.mensagens).toEqual([FRASE_ENCAMINHAR]);
      expect(r.saida.passarParaHumano).not.toBeNull();
    }
  });

  it("nunca diz que confirmou, remarcou ou cancelou sessão", () => {
    for (const texto of ["Pronto, sua sessão está confirmada!", "Sua sessão foi remarcada para quinta.", "Ficou cancelada, tá?"]) {
      const r = aplicarTravasPaciente(s([texto]));
      expect(r.motivo).toBe("afirmou mudança de sessão");
      expect(r.saida.mensagens).toEqual([FRASE_ENCAMINHAR]);
    }
  });

  it("encaminhamento sem a frase: a frase é acrescentada", () => {
    const r = aplicarTravasPaciente(s(["Entendi, sinto muito."], "quer remarcar"));
    expect(r.saida.mensagens).toEqual(["Entendi, sinto muito.", FRASE_ENCAMINHAR]);
    expect(r.saida.passarParaHumano).toEqual({ resumo: "quer remarcar" });
  });

  it("encaminhamento com 3 mensagens: a frase entra no lugar da última", () => {
    const r = aplicarTravasPaciente(s(["a", "b", "c"], "x"));
    expect(r.saida.mensagens).toEqual(["a", "b", FRASE_ENCAMINHAR]);
  });

  it("frase dita sem a passagem: passa para humano mesmo assim", () => {
    const r = aplicarTravasPaciente(s([FRASE_ENCAMINHAR]));
    expect(r.saida.passarParaHumano).not.toBeNull();
    expect(r.saida.mensagens).toEqual([FRASE_ENCAMINHAR]);
  });

  it("promessa sem entrega (\"já te passo\") vira encaminhamento", () => {
    const r = aplicarTravasPaciente(s(["Claro! Já te passo o link 😊"]));
    expect(r.motivo).toBe("promessa sem entrega");
    expect(r.saida.mensagens).toEqual([FRASE_ENCAMINHAR]);
    expect(r.saida.passarParaHumano).not.toBeNull();
  });

  it("encaminhamento correto não é alterado", () => {
    const entrada = s(["Que pena! 😕", FRASE_ENCAMINHAR], "quer cancelar");
    expect(aplicarTravasPaciente(entrada)).toEqual({ saida: entrada, motivo: null });
  });

  it("agradecimento sem resposta (lista vazia) é permitido", () => {
    expect(aplicarTravasPaciente(s([]))).toEqual({ saida: s([]), motivo: null });
  });
});

describe("prompts: horários", () => {
  it("modo paciente: sem horário de funcionamento; horário/reposição vão para a equipe", () => {
    const p = lerPrompt("paciente-consultorio.md");
    expect(p).not.toMatch(/8h às 18h/);
    expect(p).not.toContain("Horário de funcionamento");
    expect(p).toContain("qualquer pergunta sobre dias e horários de atendimento, disponibilidade, encaixe ou reposição");
    expect(p).toContain(FRASE_ENCAMINHAR);
    expect(p).toContain("Faltam [N] sessões");
  });

  it("modo lead: horários novos, só se o lead perguntar", () => {
    const p = lerPrompt("lead-consultorio.md");
    expect(p).toContain("segundas e quartas, das 14h às 19h; terças e quintas, das 8h30 às 12h");
    expect(p).toContain("Só informe se a pessoa perguntar em que dia ou horário pode agendar a avaliação");
    expect(p).not.toContain("segundas e quartas à tarde; terças e quintas pela manhã");
  });
});
