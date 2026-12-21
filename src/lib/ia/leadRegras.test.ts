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
  esperaRespostaMs,
  removerRepeticoesLead,
  LEGENDA_MIDIA_KIT,
  respostaAnteriorInterrompida,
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

  it("no máximo 2 mensagens: a primeira (ex.: acolhimento) fica sozinha e as seguintes viram uma, com os botões da última", () => {
    const saida = normalizarSaidaLead({
      ...base,
      mensagens: [{ texto: " " }, ...msgs(3), { texto: "Vamos agendar?", botoes: ["SIM", "TIRAR DÚVIDAS"] }],
    });
    expect(saida?.mensagens).toEqual([
      { texto: "m1", botoes: [] },
      { texto: "m2\n\nm3\n\nVamos agendar?", botoes: ["SIM", "TIRAR DÚVIDAS"] },
    ]);
  });

  it("acolhimento + validação + autoridade + convite: o acolhimento não é juntado com o elogio da Dra.", () => {
    const saida = normalizarSaidaLead({
      ...base,
      mensagens: [
        { texto: "Carla, travar nas reuniões deve incomodar muito." },
        { texto: "Para falar com segurança, você está no lugar certo: a Dra. Pâmela é expert." },
        { texto: "Ela é uma profissional renomada." },
        { texto: "Vamos agendar sua avaliação?", botoes: ["SIM", "TIRAR DÚVIDAS"] },
      ],
    });
    expect(saida?.mensagens[0].texto).toBe("Carla, travar nas reuniões deve incomodar muito.");
    expect(saida?.mensagens[1].botoes).toEqual(["SIM", "TIRAR DÚVIDAS"]);
  });

  it("se o resto não cabe no limite de 1024 da mensagem com botões (textos fixos), a pergunta fica sozinha", () => {
    const saida = normalizarSaidaLead({
      ...base,
      mensagens: [{ texto: "a".repeat(1100) }, { texto: "b".repeat(400) }, { texto: "c".repeat(700) }, { texto: "Online ou presencial?", botoes: ["ONLINE", "PRESENCIAL"] }],
    });
    expect(saida?.mensagens.map((m) => m.texto.length)).toEqual([1100 + 400 + 700 + 4, "Online ou presencial?".length]);
    expect(saida?.mensagens[1].botoes).toEqual(["ONLINE", "PRESENCIAL"]);
  });

  it("aceita exatamente 2 mensagens sem juntar", () => {
    expect(normalizarSaidaLead({ ...base, mensagens: msgs(2) })?.mensagens.map((m) => m.texto)).toEqual(["m1", "m2"]);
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
    const m = msgs(2);
    const saida = normalizarSaidaLead({ ...base, mensagens: [{ ...m[0], enviarMidiaKitDepois: true }, m[1]] });
    expect(saida?.posicaoMidiaKit).toBe(1);
    expect(tipos(saida)).toEqual(["m1", "PDF", "m2"]);
  });

  it("formato antigo de 4 mensagens com o PDF no meio → 2 mensagens, PDF antes da última", () => {
    const m = msgs(4);
    const saida = normalizarSaidaLead({ ...base, mensagens: [m[0], m[1], { ...m[2], enviarMidiaKitDepois: true }, m[3]] });
    expect(tipos(saida)).toEqual(["m1", "PDF", "m2\n\nm3\n\nm4"]);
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
    expect(tipos(saida)).toEqual(["m1", "PDF", "m2\n\nm3"]);
  });

  it("formato antigo (enviarMidiaKit sem posição) → antes da última mensagem", () => {
    expect(tipos(normalizarSaidaLead({ ...base, enviarMidiaKit: true, mensagens: msgs(3) }))).toEqual([
      "m1",
      "PDF",
      "m2\n\nm3",
    ]);
    expect(tipos(normalizarSaidaLead({ ...base, enviarMidiaKit: true, mensagens: msgs(1) }))).toEqual(["PDF", "m1"]);
    expect(tipos(normalizarSaidaLead({ ...base, enviarMidiaKit: true, mensagens: [] }))).toEqual(["PDF"]);
  });

  it("marca numa mensagem descartada (vazia ou além da 10ª) → antes da última", () => {
    const m = msgs(11);
    const vazia = normalizarSaidaLead({ ...base, mensagens: [m[0], { texto: " ", enviarMidiaKitDepois: true }, m[1]] });
    expect(tipos(vazia)).toEqual(["m1", "PDF", "m2"]);
    const alem = normalizarSaidaLead({ ...base, mensagens: [...m.slice(0, 10), { ...m[10], enviarMidiaKitDepois: true }] });
    expect(tipos(alem)).toEqual(["m1", "PDF", "m2\n\nm3\n\nm4\n\nm5\n\nm6\n\nm7\n\nm8\n\nm9\n\nm10"]);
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

describe("espera antes de responder (§10.33)", () => {
  it("padrão 25 s; WHATSAPP_IA_ESPERA_SEGUNDOS muda; inválido volta ao padrão; teto de 60 s", () => {
    expect(esperaRespostaMs({})).toBe(25_000);
    expect(esperaRespostaMs({ WHATSAPP_IA_ESPERA_SEGUNDOS: "10" })).toBe(10_000);
    expect(esperaRespostaMs({ WHATSAPP_IA_ESPERA_SEGUNDOS: "0,5" })).toBe(500);
    expect(esperaRespostaMs({ WHATSAPP_IA_ESPERA_SEGUNDOS: "0" })).toBe(0);
    expect(esperaRespostaMs({ WHATSAPP_IA_ESPERA_SEGUNDOS: "abc" })).toBe(25_000);
    expect(esperaRespostaMs({ WHATSAPP_IA_ESPERA_SEGUNDOS: "-3" })).toBe(25_000);
    expect(esperaRespostaMs({ WHATSAPP_IA_ESPERA_SEGUNDOS: "300" })).toBe(60_000);
  });
});

describe("histórico: edição antiga e mensagem apagada não entram", () => {
  it("entrada tipo edit/revoke fica de fora (sem marcador '[mensagem do tipo edit]')", () => {
    const turnos = montarHistorico([
      { direcao: "entrada", texto: "Tenho refluxo", tipo: "text" },
      { direcao: "entrada", texto: "", tipo: "edit" },
      { direcao: "entrada", texto: "", tipo: "revoke" },
      { direcao: "entrada", texto: "", tipo: "audio" },
    ]);
    expect(turnos).toEqual([{ role: "user", content: "Tenho refluxo\n[mensagem do tipo audio, sem texto]" }]);
  });
});

describe("sem repetição (§10.33)", () => {
  const AUTORIDADE =
    "Ela é uma profissional renomada, que possui metodologia e protocolos em Voz Profissional e Comunicação protegidos por direitos autorais, tamanha a satisfação de seus clientes.";
  const saida = (mensagens: { texto: string; botoes?: string[] }[], posicaoMidiaKit: number | null = null): SaidaLead => ({
    mensagens: mensagens.map((m) => ({ texto: m.texto, botoes: m.botoes ?? [] })),
    posicaoMidiaKit,
    passarParaHumano: null,
    encerrar: false,
  });

  it("caso real (Rafaela, 21/12): apresentação da Dra. e mídia kit já enviados não saem de novo", () => {
    const { saida: s, removidas } = removerRepeticoesLead(
      saida(
        [
          { texto: `Para falar sem cansar a voz, você está no lugar certo. ${AUTORIDADE}` },
          { texto: "Vamos agendar sua avaliação?", botoes: ["SIM", "TIRAR DÚVIDAS"] },
        ],
        1
      ),
      { textosEnviados: [AUTORIDADE, `[Mídia kit enviado: x.pdf]\n${LEGENDA_MIDIA_KIT}`], midiaKitJaEnviado: true }
    );
    expect(s.mensagens).toEqual([
      { texto: "Para falar sem cansar a voz, você está no lugar certo.", botoes: [] },
      { texto: "Vamos agendar sua avaliação?", botoes: ["SIM", "TIRAR DÚVIDAS"] },
    ]);
    expect(s.posicaoMidiaKit).toBeNull();
    expect(removidas).toEqual([AUTORIDADE]);
  });

  it("com o PDF nesta resposta, a frase 'Esse é o material de apresentação' sai como legenda, não como texto", () => {
    const { saida: s } = removerRepeticoesLead(
      saida([{ texto: `Você está no lugar certo. ${LEGENDA_MIDIA_KIT}` }, { texto: "Vamos agendar?", botoes: ["SIM"] }], 1),
      { textosEnviados: [], midiaKitJaEnviado: false }
    );
    expect(s.mensagens[0].texto).toBe("Você está no lugar certo.");
    expect(s.posicaoMidiaKit).toBe(1);
  });

  it("mensagem inteira repetida some; pergunta repetida fica (a conversa precisa seguir)", () => {
    const convite = "O próximo passo é a avaliação com a Dra. Pâmela, pra chegarmos exatamente no que a sua voz precisa.";
    const { saida: s } = removerRepeticoesLead(
      saida([{ texto: AUTORIDADE }, { texto: `${convite} Vamos agendar sua avaliação?`, botoes: ["SIM"] }], 1),
      { textosEnviados: [AUTORIDADE, `${convite} Vamos agendar sua avaliação?\n[Botões: SIM]`], midiaKitJaEnviado: false }
    );
    expect(s.mensagens).toEqual([{ texto: "Vamos agendar sua avaliação?", botoes: ["SIM"] }]);
    expect(s.posicaoMidiaKit).toBe(0); // o PDF continua antes do convite
  });

  it("frases curtas e a frase de retorno podem repetir; texto fixo do roteiro não é recortado", () => {
    const fixo = "💳 *Formas de pagamento*\n• *PIX* 💵\n• *Cartão de Crédito* (com acréscimo de juros conforme as parcelas escolhidas, até 12x)";
    const entrada = saida([{ texto: "Que bom! 😊" }, { texto: fixo }]);
    expect(removerRepeticoesLead(entrada, { textosEnviados: ["Que bom! 😊", fixo], midiaKitJaEnviado: false }).saida).toBe(entrada);
    const retorno = saida([{ texto: MENSAGEM_PASSAGEM_HUMANO }]);
    expect(removerRepeticoesLead(retorno, { textosEnviados: [MENSAGEM_PASSAGEM_HUMANO], midiaKitJaEnviado: false }).saida).toBe(retorno);
  });

  it("compara sem acento, emoji e pontuação", () => {
    const { saida: s } = removerRepeticoesLead(saida([{ texto: "A Dra. Pâmela é expert em Comunicação e Voz profissional! 🙌 Me conta mais?" }]), {
      textosEnviados: ["a dra pamela e expert em comunicacao e voz profissional"],
      midiaKitJaEnviado: false,
    });
    expect(s.mensagens[0].texto).toBe("Me conta mais?");
  });
});

describe("prompt do lead: 2 mensagens, sem repetir, sem inventar (§10.33)", () => {
  const prompt = carregarPromptPlanilha();

  it("no máximo 2 mensagens, lendo todas as mensagens seguidas e respondendo primeiro a pergunta", () => {
    expect(prompt).toContain("**No máximo 2 mensagens por resposta.**");
    expect(prompt).toContain("**Responda primeiro o que ela perguntou**");
    expect(prompt).not.toMatch(/no máximo 5 mensagens/);
    expect(prompt).toContain("etapas 8 a 14: são exatamente 2 mensagens");
  });

  it("apresentação da Dra. e mídia kit uma vez só por conversa", () => {
    expect(prompt).toContain("saem **uma vez só por conversa**");
    expect(prompt).toContain("Nunca repita uma frase que você já enviou nesta conversa");
  });

  it("não ensina mais a dizer que a Dra. já acompanhou muitos pacientes com a queixa", () => {
    expect(prompt).not.toContain("Ela já acompanhou *muitos pacientes*");
    expect(prompt).toContain('"ela já acompanhou muitos pacientes com fenda vocal"');
    expect(prompt).toContain("Não diga que ela já atendeu, acompanhou ou tratou a queixa específica da pessoa.");
  });
});

describe("resposta anterior interrompida (§10.33)", () => {
  const e = (texto: string) => ({ direcao: "entrada", texto, tipo: "text" });
  const ia = (texto: string, tipo = "livre") => ({ direcao: "saida", texto, tipo, respondidaPorIa: true });

  it("caso: só o acolhimento saiu e a pessoa escreveu de novo → interrompida", () => {
    expect(
      respostaAnteriorInterrompida([
        e("oi, tenho rouquidão"),
        e("fico sem voz no fim do dia"),
        ia("Israel, perder a voz no fim do dia e lidar com rouquidão é bem incômodo mesmo."),
        e("tamem tenho refluxo"),
      ])
    ).toBe(true);
  });

  it("terminou em pergunta, botões ou frase de retorno → não", () => {
    expect(respostaAnteriorInterrompida([e("oi"), ia("Qual é a sua dúvida? 😊"), e("o preço")])).toBe(false);
    expect(respostaAnteriorInterrompida([e("oi"), ia("Vamos agendar?\n[Botões: SIM]", "botoes"), e("sim")])).toBe(false);
    expect(respostaAnteriorInterrompida([e("oi"), ia(MENSAGEM_PASSAGEM_HUMANO), e("ok")])).toBe(false);
  });

  it("PDF no fim não conta; sem mensagem nova da pessoa, ou última saída humana → não", () => {
    expect(respostaAnteriorInterrompida([e("oi"), ia("Ela é renomada."), ia("[Mídia kit]", "documento"), e("e aí?")])).toBe(true);
    expect(respostaAnteriorInterrompida([e("oi"), ia("Ela é renomada.")])).toBe(false);
    expect(respostaAnteriorInterrompida([e("oi"), { direcao: "saida", texto: "oi, aqui é a Dai", tipo: "text", respondidaPorIa: false }, e("oi")])).toBe(false);
    expect(respostaAnteriorInterrompida([e("oi"), ia("Ela é renomada."), { direcao: "entrada", texto: "", tipo: "revoke" }])).toBe(false);
  });

  it("o contexto avisa a IA para continuar de onde parou, considerando todas as mensagens", () => {
    const base = { agora: new Date("2026-12-21T06:36:30Z"), nomeContato: "Israel", palavraCta: null, origem: "pessoa_escreveu" as const };
    expect(montarContexto(base)).not.toContain("Sua resposta anterior ficou pela metade");
    const ctx = montarContexto({ ...base, respostaAnteriorInterrompida: true });
    expect(ctx).toContain("Sua resposta anterior ficou pela metade");
    expect(ctx).toContain("inclusive as que você já comentou");
  });
});

describe("prompt do lead: queixa de saúde ligada à voz não passa para humano", () => {
  const prompt = carregarPromptPlanilha();

  it("refluxo, gastrite, nódulo... são queixa normal: acolher em 1 frase e seguir o roteiro", () => {
    expect(prompt).toContain("**Queixa de saúde ligada à voz** (refluxo, esofagite, gastrite");
    expect(prompt).toContain("não um motivo para passar para a equipe: acolha em 1 frase curta citando as queixas e siga o roteiro");
    expect(prompt).toContain("Queixa de saúde ligada à voz (refluxo, gastrite, nódulo, fenda e parecidos) **não** é motivo de passagem");
    expect(prompt).not.toContain("contar algo de saúde delicado ou urgente");
  });

  it("várias queixas em mensagens separadas: citar todas; resposta interrompida: continuar", () => {
    expect(prompt).toContain("cite todas, com as palavras dela");
    expect(prompt).toContain("continue o roteiro de onde parou");
  });
});
