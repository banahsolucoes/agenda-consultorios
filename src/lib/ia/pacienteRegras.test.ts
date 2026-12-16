import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  FRASE_ENCAMINHAR,
  FRASE_ENCAMINHAR_SOBRIA,
  aplicarTravasPaciente,
  decidirModoPaciente,
  handoffPendente,
  iaPacienteHabilitada,
  montarContextoPaciente,
  motivoNaoResponderPaciente,
  normalizarSaidaPaciente,
  saidaPacienteSemEmojisAlegres,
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
      acolhimentoTriste: false,
    });
    expect(normalizarSaidaPaciente({ mensagens: [], passarParaHumano: null })).toEqual({ mensagens: [], passarParaHumano: null, acolhimentoTriste: false });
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

// Acolhimento quando a pessoa conta algo pessoal (ARCHITECTURE.md §10.27).
// O comportamento com a IA de verdade fica em acolhimento.eval.test.ts.
describe("prompts: acolhimento", () => {
  const SECAO = "## Acolhimento: quando a pessoa conta algo pessoal";

  for (const arquivo of ["lead-consultorio.md", "paciente-consultorio.md"]) {
    it(`${arquivo}: 1ª mensagem acolhe (nome, palavras próprias, sem elogio), sem diagnóstico, sem forçar`, () => {
      const p = lerPrompt(arquivo);
      expect(p).toContain(SECAO);
      expect(p).toMatch(/perda, a morte de alguém, doença, a idade, insegurança, frustração, medo/);
      expect(p).toMatch(/a PRIMEIRA mensagem da sua resposta é só de acolhimento/);
      expect(p).toMatch(/Comece pelo (primeiro )?nome da pessoa/);
      expect(p).toMatch(/Reconheça com as suas palavras o que ela contou/);
      expect(p).toMatch(/não fale da Dra\. Pâmela/);
      expect(p).toMatch(/não prometa resultado/);
      expect(p).toMatch(/não acolha à força/);
      expect(p).toMatch(/nunca copie as frases/i);
      // 2 ou 3 exemplos curtos, com marcador de nome (nunca o nome de uma pessoa real).
      const exemplos = p.match(/→ "\[nome\], /g) ?? [];
      expect(exemplos.length).toBeGreaterThanOrEqual(2);
      expect(exemplos.length).toBeLessThanOrEqual(3);
      // Os exemplos não repetem os casos do teste com o modelo real (acolhimento.eval.test.ts).
      expect(p).not.toMatch(/sinto muito pela perda|igreja|professor faleceu|mãe faleceu/);
    });

    it(`${arquivo}: luto, doença ou situação triste → nenhum emoji alegre; 🙏 pode`, () => {
      const p = lerPrompt(arquivo);
      expect(p).toMatch(/Luto, doença ou outra situação triste: nenhum emoji alegre \(😊 😄 🙂 🎉 ✨ 🙌 ❤️ e parecidos\) em NENHUMA mensagem dessa resposta/);
      expect(p).toContain("🙏 pode");
      expect(p).toContain("marque `acolhimentoTriste: true`");
    });

    it(`${arquivo}: nenhuma frase pronta "Entendi perfeitamente" para copiar`, () => {
      const p = lerPrompt(arquivo);
      // Só aparece dentro da regra que proíbe usá-la.
      expect(p).not.toMatch(/^"Entendi perfeitamente/m);
      expect(p).not.toMatch(/"Entendi perfeitamente\. /);
      expect(p).toMatch(/(Abrir uma mensagem|Nunca abra uma mensagem) com "Entendi perfeitamente"/);
    });
  }

  it("modo lead: acolhimento é a 1ª mensagem do bloco 4–7 e a validação se liga ao objetivo", () => {
    const p = lerPrompt("lead-consultorio.md");
    expect(p).toContain("a primeira mensagem desse bloco é o acolhimento");
    expect(p).toContain("(o bloco fica com 5 mensagens)");
    expect(p).toContain("**4. Validação** (sempre com as suas palavras, ligada ao que a pessoa contou)");
    expect(p).toContain("citando esse objetivo com as palavras dela");
    expect(p).toContain("Emendar elogio da Dra. Pâmela na mesma mensagem do acolhimento.");
    // O conteúdo da autoridade continua lá.
    expect(p).toContain("expert em Comunicação e Voz profissional, tem mais de 25 anos de experiência");
  });

  it("lead: validação de caso complexo (gagueira, nódulos...) acolhe sem prometer prazo nem resultado", () => {
    const p = lerPrompt("lead-consultorio.md");
    expect(p).toContain("Você está em ótimas mãos!");
    expect(p).toContain("Não acrescente prazo nem resultado a essa validação");
    // Nenhum texto pronto ou informação diz que há resultado já na primeira sessão.
    expect(p).not.toMatch(/perceberam resultados/);
    expect(p).not.toMatch(/relatos de resultados/);
  });
});

describe("acolhimento triste: sem emoji alegre (paciente)", () => {
  it("normalizar: acolhimentoTriste só é true quando o modelo manda true", () => {
    expect(normalizarSaidaPaciente({ mensagens: ["Oi"], passarParaHumano: null, acolhimentoTriste: true })?.acolhimentoTriste).toBe(true);
    expect(normalizarSaidaPaciente({ mensagens: ["Oi"], passarParaHumano: null })?.acolhimentoTriste).toBe(false);
  });

  it("tira os emojis alegres de todas as mensagens e troca a frase de encaminhar pela versão com 🙏", () => {
    const saida: SaidaPaciente = {
      mensagens: ["Bia, sinto muito 😊 que fase difícil 🙏", FRASE_ENCAMINHAR],
      passarParaHumano: { resumo: "Falta por luto" },
      acolhimentoTriste: true,
    };
    expect(saidaPacienteSemEmojisAlegres(saida).mensagens).toEqual(["Bia, sinto muito que fase difícil 🙏", FRASE_ENCAMINHAR_SOBRIA]);
    expect(FRASE_ENCAMINHAR_SOBRIA).toBe("Vamos verificar aqui e já te retornamos 🙏");
  });

  it("sem acolhimento triste, nada muda", () => {
    const saida: SaidaPaciente = { mensagens: [FRASE_ENCAMINHAR], passarParaHumano: { resumo: "x" }, acolhimentoTriste: false };
    expect(saidaPacienteSemEmojisAlegres(saida)).toBe(saida);
  });

  it("a frase inserida pelas travas também sai sem 😊 (filtro depois das travas)", () => {
    const travada = aplicarTravasPaciente({ mensagens: ["Bia, que fase difícil."], passarParaHumano: { resumo: "luto" }, acolhimentoTriste: true });
    expect(travada.saida.mensagens).toEqual(["Bia, que fase difícil.", FRASE_ENCAMINHAR]);
    expect(saidaPacienteSemEmojisAlegres(travada.saida).mensagens).toEqual(["Bia, que fase difícil.", FRASE_ENCAMINHAR_SOBRIA]);
    // Resposta bloqueada (citou valor) mantém a marca.
    const bloqueada = aplicarTravasPaciente({ mensagens: ["Custa R$ 400"], passarParaHumano: null, acolhimentoTriste: true });
    expect(saidaPacienteSemEmojisAlegres(bloqueada.saida).mensagens).toEqual([FRASE_ENCAMINHAR_SOBRIA]);
  });
});

describe("frase de retorno do paciente", () => {
  it("é a mesma do lead: \"Vamos verificar aqui e já te retornamos\" (😊, ou 🙏 no acolhimento triste)", () => {
    expect(FRASE_ENCAMINHAR).toBe("Vamos verificar aqui e já te retornamos 😊");
    expect(FRASE_ENCAMINHAR_SOBRIA).toBe("Vamos verificar aqui e já te retornamos 🙏");
  });

  it("o prompt do paciente usa a frase nova, no plural, e não manda dizer \"vou encaminhar\"", () => {
    const p = lerPrompt("paciente-consultorio.md");
    expect(p).toContain('envie exatamente "Vamos verificar aqui e já te retornamos 😊"');
    expect(p).toContain('"Vamos verificar aqui e já te retornamos 🙏"');
    expect(p).toContain('Nunca diga "vou encaminhar" nem cite a equipe.');
    expect(p).not.toMatch(/"Vou encaminhar|Estamos verificando isso aqui/);
  });

  it("trava: mensagem que cita encaminhar para a equipe vira a frase de retorno, com passagem", () => {
    const r = aplicarTravasPaciente({ mensagens: ["Bia, tudo bem?", "Vou encaminhar para a equipe e já te retornamos 😊"], passarParaHumano: null });
    expect(r.saida.mensagens).toEqual(["Bia, tudo bem?", FRASE_ENCAMINHAR]);
    expect(r.saida.passarParaHumano).not.toBeNull();
    expect(r.motivo).toBe("frase de encaminhamento sem a passagem");

    const comPassagem = aplicarTravasPaciente({ mensagens: ["Vou encaminhar pra nossa equipe, tá?"], passarParaHumano: { resumo: "x" } });
    expect(comPassagem.saida.mensagens).toEqual([FRASE_ENCAMINHAR]);
    expect(comPassagem.motivo).toBe("citou encaminhar para a equipe");
  });

  it("a frase nova dita pela IA conta como a frase de encaminhar (não duplica)", () => {
    const r = aplicarTravasPaciente({ mensagens: [FRASE_ENCAMINHAR], passarParaHumano: { resumo: "x" } });
    expect(r.motivo).toBeNull();
    expect(r.saida.mensagens).toEqual([FRASE_ENCAMINHAR]);
  });
});

describe("prompts: quem é a Daiane (lead e paciente)", () => {
  for (const arquivo of ["lead-consultorio.md", "paciente-consultorio.md"]) {
    it(`${arquivo}: resposta a "é robô?", feminino e nada inventado sobre a Dra.`, () => {
      const p = lerPrompt(arquivo);
      expect(p).toContain(
        '"Sou a Daiane, o atendimento automático do consultório da Dra. Pâmela 😊 Se preferir falar com uma pessoa, é só me dizer."'
      );
      expect(p).toContain('nunca use "assistente digital". Fora dessa pergunta, não toque no assunto.');
      expect(p).not.toMatch(/"Sou a assistente digital/);
      expect(p).toContain('Você é mulher: fale sempre no feminino sobre você ("obrigada", "ocupada", "encantada"), nunca no masculino.');
      expect(p).toContain("Afirmar sobre a Dra. Pâmela qualquer coisa que não esteja escrita nestas instruções");
      expect(p).toContain('"ela já acompanhou muitos cantores"');
      expect(p).not.toContain("Vamos confirmar isso aqui");
    });
  }
});
