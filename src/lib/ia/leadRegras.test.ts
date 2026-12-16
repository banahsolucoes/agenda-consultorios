import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  MAX_RESPOSTAS_IA_POR_CONVERSA,
  MENSAGEM_PASSAGEM_HUMANO,
  contarRespostasIa,
  ehPromessaSemEntrega,
  estadoAposEcoHumano,
  garantirEntregaOuPassagem,
  houveMensagemHumanaRecente,
  iaLeadHabilitada,
  montarContexto,
  montarHistorico,
  motivoBloqueioCanalLead,
  motivoParaNaoResponder,
  normalizarSaidaLead,
  planejarEnvios,
  somenteTesteCanalLead,
  tempoDigitacaoMs,
  truncar,
  type SaidaLead,
  MENSAGEM_PASSAGEM_HUMANO_SOBRIA,
  saidaLeadSemEmojisAlegres,
  semEmojisAlegres,
} from "./leadRegras";

const carregarPromptPlanilha = () =>
  readFileSync(path.join(process.cwd(), "src/lib/whatsapp/prompts/lead-consultorio.md"), "utf-8");

const base = { mensagens: [], passarParaHumano: null, encerrar: false };
const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ texto: `m${i + 1}`, botoes: [] as string[] }));

describe("normalizarSaidaLead", () => {
  it("aceita JSON válido em string", () => {
    const saida = normalizarSaidaLead(
      JSON.stringify({ ...base, mensagens: [{ texto: "Oi!", botoes: ["QUERO", "AGORA NÃO"] }] })
    );
    expect(saida).toEqual({
      ...base,
      posicaoMidiaKit: null,
      mensagens: [{ texto: "Oi!", botoes: ["QUERO", "AGORA NÃO"] }],
      acolhimentoTriste: false,
    });
  });

  it("JSON inválido → null", () => {
    expect(normalizarSaidaLead("{nao é json")).toBeNull();
    expect(normalizarSaidaLead(null)).toBeNull();
    expect(normalizarSaidaLead("[]")).toBeNull();
  });

  it("campos obrigatórios ausentes ou com tipo errado → null", () => {
    expect(normalizarSaidaLead({ mensagens: [] })).toBeNull();
    expect(normalizarSaidaLead({ ...base, mensagens: "oi" })).toBeNull();
    expect(normalizarSaidaLead({ ...base, encerrar: "sim" })).toBeNull();
    expect(normalizarSaidaLead({ ...base, mensagens: [{ texto: 1 }] })).toBeNull();
    expect(normalizarSaidaLead({ ...base, mensagens: [{ texto: "a", botoes: [1] }] })).toBeNull();
    expect(normalizarSaidaLead({ ...base, passarParaHumano: { resumo: 3 } })).toBeNull();
    expect(normalizarSaidaLead({ ...base, enviarMidiaKit: "sim" })).toBeNull();
    expect(normalizarSaidaLead({ ...base, mensagens: [{ texto: "a", enviarMidiaKitDepois: "sim" }] })).toBeNull();
  });

  it("botões: corta em 20 caracteres, no máximo 3, sem vazios nem repetidos", () => {
    const saida = normalizarSaidaLead({
      ...base,
      mensagens: [
        {
          texto: "Escolha",
          botoes: ["  SIM  ", "", "SIM", "TIRAR DÚVIDAS COM A EQUIPE AGORA", "ONLINE", "PRESENCIAL"],
        },
      ],
    });
    expect(saida?.mensagens[0].botoes).toEqual(["SIM", "TIRAR DÚVIDAS COM A", "ONLINE"]);
    for (const b of saida!.mensagens[0].botoes) expect(Array.from(b).length).toBeLessThanOrEqual(20);
  });

  it("corte de botão não parte emoji ao meio", () => {
    expect(truncar("😊".repeat(25), 20)).toBe("😊".repeat(20));
  });

  it("no máximo 5 mensagens, descartando textos vazios", () => {
    const saida = normalizarSaidaLead({
      ...base,
      mensagens: [{ texto: " " }, ...msgs(7)],
    });
    expect(saida?.mensagens.map((m) => m.texto)).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    expect(saida?.mensagens[0].botoes).toEqual([]);
  });

  it("aceita exatamente 5 mensagens", () => {
    expect(normalizarSaidaLead({ ...base, mensagens: msgs(5) })?.mensagens).toHaveLength(5);
  });

  it("corpo de mensagem com botões cortado em 1024", () => {
    const saida = normalizarSaidaLead({ ...base, mensagens: [{ texto: "a".repeat(2000), botoes: ["OK"] }] });
    expect(saida?.mensagens[0].texto.length).toBe(1024);
  });

  it("mantém ações", () => {
    const saida = normalizarSaidaLead({
      ...base,
      encerrar: true,
      passarParaHumano: { resumo: " Maria, online, tarde " },
    });
    expect(saida?.encerrar).toBe(true);
    expect(saida?.passarParaHumano).toEqual({ resumo: "Maria, online, tarde" });
    expect(saida?.posicaoMidiaKit).toBeNull();
  });
});

describe("posição do mídia kit", () => {
  const tipos = (saida: ReturnType<typeof normalizarSaidaLead>) =>
    planejarEnvios(saida!).map((e) => (e.tipo === "documento" ? "PDF" : e.texto));

  it("logo depois da mensagem marcada", () => {
    const m = msgs(4);
    const saida = normalizarSaidaLead({ ...base, mensagens: [m[0], m[1], { ...m[2], enviarMidiaKitDepois: true }, m[3]] });
    expect(saida?.posicaoMidiaKit).toBe(3);
    expect(tipos(saida)).toEqual(["m1", "m2", "m3", "PDF", "m4"]);
  });

  it("marcada na última mensagem → PDF no fim", () => {
    const m = msgs(2);
    const saida = normalizarSaidaLead({ ...base, mensagens: [m[0], { ...m[1], enviarMidiaKitDepois: true }] });
    expect(tipos(saida)).toEqual(["m1", "m2", "PDF"]);
  });

  it("várias marcas → vale a primeira, um PDF só", () => {
    const m = msgs(3);
    const saida = normalizarSaidaLead({
      ...base,
      mensagens: [{ ...m[0], enviarMidiaKitDepois: true }, { ...m[1], enviarMidiaKitDepois: true }, m[2]],
    });
    expect(tipos(saida)).toEqual(["m1", "PDF", "m2", "m3"]);
  });

  it("formato antigo (enviarMidiaKit sem posição) → antes da última mensagem", () => {
    expect(tipos(normalizarSaidaLead({ ...base, enviarMidiaKit: true, mensagens: msgs(3) }))).toEqual([
      "m1",
      "m2",
      "PDF",
      "m3",
    ]);
    expect(tipos(normalizarSaidaLead({ ...base, enviarMidiaKit: true, mensagens: msgs(1) }))).toEqual(["PDF", "m1"]);
    expect(tipos(normalizarSaidaLead({ ...base, enviarMidiaKit: true, mensagens: [] }))).toEqual(["PDF"]);
  });

  it("marca numa mensagem descartada (vazia ou além da 5ª) → antes da última", () => {
    const m = msgs(6);
    const vazia = normalizarSaidaLead({ ...base, mensagens: [m[0], { texto: " ", enviarMidiaKitDepois: true }, m[1]] });
    expect(tipos(vazia)).toEqual(["m1", "PDF", "m2"]);
    const alem = normalizarSaidaLead({ ...base, mensagens: [...m.slice(0, 5), { ...m[5], enviarMidiaKitDepois: true }] });
    expect(tipos(alem)).toEqual(["m1", "m2", "m3", "m4", "PDF", "m5"]);
  });

  it("enviarMidiaKit false e sem marca → sem PDF; botões viram envio de botões", () => {
    const saida = normalizarSaidaLead({
      ...base,
      enviarMidiaKit: false,
      mensagens: [{ texto: "Escolha", botoes: ["SIM", "NÃO"] }],
    });
    expect(planejarEnvios(saida!)).toEqual([{ tipo: "botoes", texto: "Escolha", botoes: ["SIM", "NÃO"] }]);
  });
});

describe("tempoDigitacaoMs", () => {
  it("45 ms por caractere", () => {
    expect(tempoDigitacaoMs({ tipo: "livre", texto: "a".repeat(100) })).toBe(4500);
  });
  it("mínimo 2 s", () => {
    expect(tempoDigitacaoMs({ tipo: "livre", texto: "Oi" })).toBe(2000);
    expect(tempoDigitacaoMs({ tipo: "botoes", texto: "a".repeat(44), botoes: ["SIM"] })).toBe(2000);
  });
  it("máximo 7 s", () => {
    expect(tempoDigitacaoMs({ tipo: "livre", texto: "a".repeat(1000) })).toBe(7000);
  });
  it("conta emoji como 1 caractere", () => {
    expect(tempoDigitacaoMs({ tipo: "livre", texto: "😊".repeat(100) })).toBe(4500);
  });
  it("documento: 3 s fixos", () => {
    expect(tempoDigitacaoMs({ tipo: "documento" })).toBe(3000);
  });
});

describe("iaLeadHabilitada", () => {
  it("default desligada", () => {
    expect(iaLeadHabilitada({})).toBe(false);
    expect(iaLeadHabilitada({ WHATSAPP_IA_LEAD_ATIVA: "false" })).toBe(false);
    expect(iaLeadHabilitada({ WHATSAPP_IA_LEAD_ATIVA: "1" })).toBe(false);
  });
  it("liga só com 'true' e kill switch geral não desligado", () => {
    expect(iaLeadHabilitada({ WHATSAPP_IA_LEAD_ATIVA: "true" })).toBe(true);
    expect(iaLeadHabilitada({ WHATSAPP_IA_LEAD_ATIVA: "true", WHATSAPP_IA_ATIVA: "true" })).toBe(true);
    expect(iaLeadHabilitada({ WHATSAPP_IA_LEAD_ATIVA: "true", WHATSAPP_IA_ATIVA: "false" })).toBe(false);
  });
});

describe("motivoParaNaoResponder", () => {
  const ok = { iaHabilitada: true, estadoConversa: "aberta", mensagemId: "m2", ultimaEntradaId: "m2" };

  it("responde quando tudo libera", () => {
    expect(motivoParaNaoResponder(ok)).toBeNull();
  });
  it("flag desligada", () => {
    expect(motivoParaNaoResponder({ ...ok, iaHabilitada: false })).toBe("ia_desligada");
  });
  it("conversa com humano ou encerrada", () => {
    expect(motivoParaNaoResponder({ ...ok, estadoConversa: "aguardando_humano" })).toBe("estado");
    expect(motivoParaNaoResponder({ ...ok, estadoConversa: "fechada" })).toBe("estado");
  });
  it("rajada: chegou mensagem mais nova", () => {
    expect(motivoParaNaoResponder({ ...ok, ultimaEntradaId: "m3" })).toBe("rajada");
    expect(motivoParaNaoResponder({ ...ok, ultimaEntradaId: null })).toBe("rajada");
  });
});

describe("contarRespostasIa", () => {
  it("conta blocos de saída da IA, não mensagens", () => {
    const e = { direcao: "entrada", texto: "x" };
    const ia = { direcao: "saida", texto: "y", respondidaPorIa: true };
    const humano = { direcao: "saida", texto: "z", respondidaPorIa: false };
    expect(contarRespostasIa([e, ia, ia, ia, e, ia, e, humano, e, ia])).toBe(3);
    expect(contarRespostasIa([])).toBe(0);
  });
  it("teto é 40", () => {
    expect(MAX_RESPOSTAS_IA_POR_CONVERSA).toBe(40);
  });
});

describe("montarHistorico", () => {
  it("junta falas seguidas, começa por user e marca mídia sem texto", () => {
    const turnos = montarHistorico([
      { direcao: "saida", texto: "Olá, modelo da planilha" },
      { direcao: "entrada", texto: "oi" },
      { direcao: "entrada", texto: "", tipo: "audio" },
      { direcao: "saida", texto: "a" },
      { direcao: "saida", texto: "b" },
      { direcao: "entrada", texto: "QUERO" },
    ]);
    expect(turnos).toEqual([
      { role: "user", content: "(conversa iniciada pela clínica)" },
      { role: "assistant", content: "Olá, modelo da planilha" },
      { role: "user", content: "oi\n[mensagem do tipo audio, sem texto]" },
      { role: "assistant", content: "a\nb" },
      { role: "user", content: "QUERO" },
    ]);
  });

  it("usa só as últimas N mensagens", () => {
    const msgs = Array.from({ length: 40 }, (_, i) => ({ direcao: i % 2 ? "saida" : "entrada", texto: `m${i}` }));
    const turnos = montarHistorico(msgs, 30);
    expect(turnos[0]).toEqual({ role: "user", content: "m10" });
    expect(turnos).toHaveLength(30);
  });
});

describe("montarContexto", () => {
  it("data e hora em São Paulo, nome e CTA", () => {
    const ctx = montarContexto({
      agora: new Date("2026-11-06T21:30:00Z"),
      nomeContato: "Maria",
      palavraCta: null,
      origem: "pessoa_escreveu",
    });
    expect(ctx).toContain("06/11/2026");
    expect(ctx).toContain("18:30");
    expect(ctx).toContain("Nome da pessoa: Maria");
    expect(ctx).toContain("Palavra do CTA: nenhuma");
    expect(ctx).toContain("Origem da conversa: pessoa_escreveu (a própria pessoa escreveu primeiro)");
  });

  it("origem planilha: valor \"planilha\", o mesmo que o prompt espera", () => {
    const ctx = montarContexto({
      agora: new Date("2026-11-06T21:30:00Z"),
      nomeContato: "Ana",
      palavraCta: "VOZ",
      origem: "planilha",
    });
    expect(ctx).toContain("Palavra do CTA: VOZ");
    expect(ctx).toContain("Origem da conversa: planilha");
    expect(carregarPromptPlanilha()).toContain('origem "planilha"');
    expect(ctx).toContain("Modelo da planilha: v1");
    expect(montarContexto({ agora: new Date(), nomeContato: "Ana", palavraCta: "VOZ", origem: "pessoa_escreveu" })).not.toContain(
      "Modelo da planilha"
    );
  });

  it("modelo v2 (§10.30): contexto avisa que a queixa já foi perguntada; prompt tem as regras do v2", () => {
    const ctx = montarContexto({
      agora: new Date("2026-11-06T21:30:00Z"),
      nomeContato: "Ana",
      palavraCta: "VOZ",
      origem: "planilha",
      modeloPlanilha: "v2",
    });
    expect(ctx).toContain("Modelo da planilha: v2 (sem botões; já perguntou as queixas ou objetivos com a voz)");
    const prompt = carregarPromptPlanilha();
    expect(prompt).toContain("**Modelo da planilha v1**");
    expect(prompt).toContain("**Modelo da planilha v2**");
    expect(prompt).toContain("a primeira resposta escrita da pessoa é a resposta à pergunta da queixa");
    expect(prompt).toContain("Nunca pergunte a queixa de novo");
  });
});

describe("canal do consultório (Coexistência)", () => {
  it("eco do app numa conversa aberta → aguardando_humano", () => {
    expect(estadoAposEcoHumano("aberta")).toBe("aguardando_humano");
  });
  it("eco do app não mexe em conversa já com humano ou fechada", () => {
    expect(estadoAposEcoHumano("aguardando_humano")).toBeNull();
    expect(estadoAposEcoHumano("fechada")).toBeNull();
  });
  it("eco do app no modo REAGENDAMENTO (§10.18) → aguardando_humano", () => {
    expect(estadoAposEcoHumano("reagendamento")).toBe("aguardando_humano");
  });

  const livre = { ehPacienteCadastrado: false, houveHumanoRecente: false, somenteTeste: false, ehNumeroTeste: false };

  it("modo REAGENDAMENTO: paciente cadastrado, aviso de 30 min e somente teste não travam; humano recente trava", () => {
    const reag = {
      ...livre,
      ehPacienteCadastrado: true,
      somenteTeste: true,
      houveLembrete30minRecente: true,
      modoReagendamento: true,
    };
    expect(motivoBloqueioCanalLead(reag)).toBeNull();
    expect(motivoBloqueioCanalLead({ ...reag, houveHumanoRecente: true })).toBe("humano_recente");
  });

  it("sem trava → IA responde", () => {
    expect(motivoBloqueioCanalLead(livre)).toBeNull();
  });
  it("paciente cadastrado → IA não responde", () => {
    expect(motivoBloqueioCanalLead({ ...livre, ehPacienteCadastrado: true })).toBe("paciente_cadastrado");
    expect(motivoBloqueioCanalLead({ ...livre, ehPacienteCadastrado: true, somenteTeste: true })).toBe(
      "paciente_cadastrado"
    );
  });
  it("número de teste ignora a regra de paciente cadastrado", () => {
    expect(
      motivoBloqueioCanalLead({ ...livre, ehPacienteCadastrado: true, somenteTeste: true, ehNumeroTeste: true })
    ).toBeNull();
  });
  it("número de teste paciente continua sujeito à regra de humano nas últimas 24h", () => {
    expect(
      motivoBloqueioCanalLead({
        ehPacienteCadastrado: true,
        houveHumanoRecente: true,
        somenteTeste: true,
        ehNumeroTeste: true,
      })
    ).toBe("humano_recente");
  });
  it("aviso de 30 min nas últimas 24h → IA não responde, inclusive número de teste", () => {
    expect(motivoBloqueioCanalLead({ ...livre, houveLembrete30minRecente: true })).toBe("lembrete_30min_recente");
    expect(
      motivoBloqueioCanalLead({
        ehPacienteCadastrado: true,
        houveHumanoRecente: false,
        somenteTeste: true,
        ehNumeroTeste: true,
        houveLembrete30minRecente: true,
      })
    ).toBe("lembrete_30min_recente");
  });
  it("recebeu o modelo da planilha → somente teste não bloqueia; demais regras continuam", () => {
    expect(motivoBloqueioCanalLead({ ...livre, somenteTeste: true, recebeuModeloPlanilha: true })).toBeNull();
    expect(
      motivoBloqueioCanalLead({ ...livre, somenteTeste: true, recebeuModeloPlanilha: true, ehPacienteCadastrado: true })
    ).toBe("paciente_cadastrado");
    expect(
      motivoBloqueioCanalLead({ ...livre, somenteTeste: true, recebeuModeloPlanilha: true, houveHumanoRecente: true })
    ).toBe("humano_recente");
  });
  it("humano nas últimas 24h → IA não responde", () => {
    expect(motivoBloqueioCanalLead({ ...livre, houveHumanoRecente: true })).toBe("humano_recente");
  });
  it("somente teste: só números de teste recebem resposta", () => {
    expect(motivoBloqueioCanalLead({ ...livre, somenteTeste: true })).toBe("somente_teste");
    expect(motivoBloqueioCanalLead({ ...livre, somenteTeste: true, ehNumeroTeste: true })).toBeNull();
  });

  it("WHATSAPP_LEAD_CANAL_SOMENTE_TESTE: ausente = true, só \"false\" desliga", () => {
    expect(somenteTesteCanalLead({})).toBe(true);
    expect(somenteTesteCanalLead({ WHATSAPP_LEAD_CANAL_SOMENTE_TESTE: "true" })).toBe(true);
    expect(somenteTesteCanalLead({ WHATSAPP_LEAD_CANAL_SOMENTE_TESTE: "" })).toBe(true);
    expect(somenteTesteCanalLead({ WHATSAPP_LEAD_CANAL_SOMENTE_TESTE: "false" })).toBe(false);
  });

  describe("houveMensagemHumanaRecente", () => {
    const agora = new Date("2026-11-24T12:00:00Z");
    const horasAtras = (h: number) => new Date(agora.getTime() - h * 60 * 60 * 1000);

    it.each([
      "confirmacao_sessao_dia",
      "confirmacao_sessao_individual",
      "confirmacao_dia_sim",
      "reagendamento_pergunta",
      "reagendamento_final",
    ])(
      "mensagem automática da confirmação do dia (%s) não conta como humano",
      (tipo) => {
        expect(
          houveMensagemHumanaRecente([{ direcao: "saida", respondidaPorIa: false, criadoEm: horasAtras(1), tipo }], agora)
        ).toBe(false);
      }
    );

    it("saída humana (eco ou inbox) há menos de 24h conta", () => {
      expect(
        houveMensagemHumanaRecente([{ direcao: "saida", respondidaPorIa: false, criadoEm: horasAtras(23) }], agora)
      ).toBe(true);
    });
    it("modelo automático da planilha não conta como humano", () => {
      expect(
        houveMensagemHumanaRecente(
          [{ direcao: "saida", respondidaPorIa: false, criadoEm: horasAtras(1), tipo: "primeiro_contato_lead" }],
          agora
        )
      ).toBe(false);
    });
    it("saída humana há mais de 24h não conta", () => {
      expect(
        houveMensagemHumanaRecente([{ direcao: "saida", respondidaPorIa: false, criadoEm: horasAtras(25) }], agora)
      ).toBe(false);
    });
    it("saída da IA e entrada do contato não contam", () => {
      expect(
        houveMensagemHumanaRecente(
          [
            { direcao: "saida", respondidaPorIa: true, criadoEm: horasAtras(1) },
            { direcao: "entrada", respondidaPorIa: false, criadoEm: horasAtras(1) },
          ],
          agora
        )
      ).toBe(false);
    });
  });
});

describe("promessa sem entrega (\"já te passo\" e nada mais)", () => {
  const saida = (textos: (string | { texto: string; botoes: string[] })[], extra: Partial<SaidaLead> = {}): SaidaLead => ({
    mensagens: textos.map((t) => (typeof t === "string" ? { texto: t, botoes: [] } : t)),
    posicaoMidiaKit: null,
    passarParaHumano: null,
    encerrar: false,
    ...extra,
  });

  it("reconhece promessas de retorno", () => {
    for (const t of [
      "Claro! Já te passo tudo isso 😊",
      "Já te envio os valores",
      "Vou verificar e te falo",
      "Vamos confirmar isso aqui e já te retornamos 😊",
      "Estamos verificando isso aqui",
      "Vamos verificar aqui e já te retornamos 😊",
      "Só um momento 😊",
    ]) {
      expect(ehPromessaSemEntrega(t), t).toBe(true);
    }
  });

  it("não confunde com respostas que seguem a conversa", () => {
    for (const t of [
      "Claro! Qual é a sua dúvida? 😊",
      "Já te passo os valores, mas antes: qual é a sua queixa?",
      "Atendemos online e presencialmente na Avenida Sagitário, 138.",
      "Esse é o material de apresentação da Dra. Pâmela Rachid.",
      "Claro, compreendemos. Estamos à disposição. Deus abençoe.",
    ]) {
      expect(ehPromessaSemEntrega(t), t).toBe(false);
    }
  });

  it("caso real (10/12): \"Claro! Já te passo tudo isso 😊\" sozinha vira aviso + passagem para humano", () => {
    const { saida: s, motivo } = garantirEntregaOuPassagem(saida(["Claro! Já te passo tudo isso 😊"]));
    expect(motivo).toContain("promessa sem entrega");
    expect(s.mensagens).toEqual([{ texto: MENSAGEM_PASSAGEM_HUMANO, botoes: [] }]);
    expect(s.passarParaHumano?.resumo).toContain("Já te passo tudo isso");
    expect(s.encerrar).toBe(false);
  });

  it("promessa no meio, com a informação e a pergunta depois: nada muda", () => {
    const entrada = saida([
      "Claro! Já te passo 😊",
      "🎄✨ *ESPECIAL DE NATAL* ... *R$ 400,00*",
      "Atendemos online para qualquer lugar e presencialmente em Alphaville.",
      { texto: "E você prefere atendimento *online* ou *presencial*? 😊", botoes: ["ONLINE", "PRESENCIAL"] },
    ]);
    const r = garantirEntregaOuPassagem(entrada);
    expect(r.motivo).toBeNull();
    expect(r.saida).toBe(entrada);
  });

  it("promessa junto com a passagem para humano é válida (ex.: etapa 16)", () => {
    const entrada = saida(["Perfeito! Vamos analisar aqui a agenda da Dra. Pâmela e já te passamos uma data para alinharmos 😊"], {
      passarParaHumano: { resumo: "online, manhã" },
    });
    expect(garantirEntregaOuPassagem(entrada)).toEqual({ saida: entrada, motivo: null });
  });

  it("aviso de retorno sem a ação: mantém o texto e passa para humano", () => {
    const { saida: s, motivo } = garantirEntregaOuPassagem(saida(["Vamos confirmar isso aqui e já te retornamos 😊"]));
    expect(motivo).not.toBeNull();
    expect(s.mensagens[0].texto).toBe("Vamos confirmar isso aqui e já te retornamos 😊");
    expect(s.passarParaHumano).not.toBeNull();
  });

  it("resposta vazia sem ação: avisa a pessoa e passa para humano", () => {
    const { saida: s, motivo } = garantirEntregaOuPassagem(saida([]));
    expect(motivo).toBe("resposta vazia");
    expect(s.mensagens).toEqual([{ texto: MENSAGEM_PASSAGEM_HUMANO, botoes: [] }]);
    expect(s.passarParaHumano).not.toBeNull();
  });

  it("despedida com ENCERRAR não é tocada", () => {
    const entrada = saida([], { encerrar: true });
    expect(garantirEntregaOuPassagem(entrada).motivo).toBeNull();
  });
});

describe("prompt: perguntas de preço e de local", () => {
  const prompt = carregarPromptPlanilha();

  it("manda responder na hora, com promoção e local, e retomar com online/presencial", () => {
    expect(prompt).toContain("## Perguntas de preço e de local");
    expect(prompt).toContain("Responda na mesma hora");
    expect(prompt).toContain("Avenida Sagitário, 138 – Alphaville – Barueri/SP");
    expect(prompt).toMatch(/termine com a pergunta da etapa 14 \(online ou presencial/);
    expect(prompt).toContain("7a. Dúvidas");
    expect(prompt).toMatch(/Pergunta de preço ou de local: siga "Perguntas de preço e de local"/);
  });

  it("não ensina mais a responder só \"Já te passo os valores\"", () => {
    expect(prompt).not.toContain("Claro! Já te passo os valores");
    expect(prompt).toContain("Nunca termine uma resposta prometendo algo para depois");
  });
});

describe("acolhimento triste: sem emoji alegre (lead)", () => {
  const base = { posicaoMidiaKit: null, passarParaHumano: null, encerrar: false };

  it("normalizar: acolhimentoTriste só é true quando o modelo manda true", () => {
    const bruto = { mensagens: [{ texto: "Oi", botoes: [] }], passarParaHumano: null, encerrar: false };
    expect(normalizarSaidaLead({ ...bruto, acolhimentoTriste: true })?.acolhimentoTriste).toBe(true);
    expect(normalizarSaidaLead(bruto)?.acolhimentoTriste).toBe(false);
  });

  it("tira emojis alegres de todas as mensagens (inclusive frases do roteiro e botões); 🙏 fica", () => {
    const saida = saidaLeadSemEmojisAlegres({
      ...base,
      acolhimentoTriste: true,
      mensagens: [
        { texto: "Ana, que fase difícil. Desejo que seu pai se recupere bem 🙏", botoes: [] },
        { texto: "🎄✨ *ESPECIAL DE NATAL* ✨🎄\nde ~R$ 800,00~ por apenas *R$ 400,00* ❤️", botoes: [] },
        { texto: "Prefere online ou presencial? 😊", botoes: ["Online 😊", "Presencial"] },
      ],
    });
    expect(saida.mensagens).toEqual([
      { texto: "Ana, que fase difícil. Desejo que seu pai se recupere bem 🙏", botoes: [] },
      { texto: "*ESPECIAL DE NATAL*\nde ~R$ 800,00~ por apenas *R$ 400,00*", botoes: [] },
      { texto: "Prefere online ou presencial?", botoes: ["Online", "Presencial"] },
    ]);
  });

  it("a frase fixa de passagem vira a versão com 🙏; mensagem só de emoji some e o mídia kit fica no lugar", () => {
    const saida = saidaLeadSemEmojisAlegres({
      ...base,
      acolhimentoTriste: true,
      posicaoMidiaKit: 2,
      mensagens: [
        { texto: "🎉", botoes: [] },
        { texto: "Esse é o material de apresentação da Dra. Pâmela Rachid.", botoes: [] },
        { texto: MENSAGEM_PASSAGEM_HUMANO, botoes: [] },
      ],
    });
    expect(saida.mensagens.map((m) => m.texto)).toEqual([
      "Esse é o material de apresentação da Dra. Pâmela Rachid.",
      MENSAGEM_PASSAGEM_HUMANO_SOBRIA,
    ]);
    expect(saida.posicaoMidiaKit).toBe(1);
  });

  it("sem acolhimento triste, nada muda", () => {
    const saida = { ...base, acolhimentoTriste: false, mensagens: [{ texto: "Que bom! 😊", botoes: [] }] };
    expect(saidaLeadSemEmojisAlegres(saida)).toBe(saida);
    expect(semEmojisAlegres("Oi 😊 tudo bem?")).toBe("Oi tudo bem?");
  });
});

describe("frase de retorno (lead e paciente)", () => {
  it("é \"Vamos verificar aqui e já te retornamos\", no plural e sem citar a equipe", () => {
    expect(MENSAGEM_PASSAGEM_HUMANO).toBe("Vamos verificar aqui e já te retornamos 😊");
    expect(MENSAGEM_PASSAGEM_HUMANO_SOBRIA).toBe("Vamos verificar aqui e já te retornamos 🙏");
  });

  it("o prompt do lead usa a frase nova e não tem as antigas", () => {
    const p = readFileSync(path.join(process.cwd(), "src/lib/whatsapp/prompts/lead-consultorio.md"), "utf-8");
    expect(p).toContain('"Vamos verificar aqui e já te retornamos 😊"');
    expect(p).not.toMatch(/Estamos verificando isso aqui|Vou encaminhar|encaminhar para a equipe/i);
  });
});
