import { describe, expect, it } from "vitest";
import { TIPOS_SAIDA_AUTOMATICA, houveMensagemHumanaRecente } from "@/lib/ia/leadRegras";
import {
  ESTADO_COMANDO_PENDENTE,
  TEMPLATE_AVISO_ATRASO,
  avisoAtrasoModeloAtivo,
  decidirAvisoAtraso,
  decidirInformeAtraso,
  decidirRespostaAtraso,
  minutosDoTexto,
  nomeProfissional,
  novoHorarioAtraso,
  planejarAvisoAtraso,
  respostaSimNao,
  textoAvisoAtraso,
  textoTempoAtraso,
  TEMPLATE_AVISO_SALA,
  TEMPLATE_AVISO_SALA_SEM_LINK,
  TEMPLATE_AVISO_SALA_SEM_LINK_V2,
  TEMPLATE_AVISO_SALA_V2,
  TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL,
  avisoSalaModeloAtivo,
  avisoSalaV2Ativo,
  casaNome,
  decidirComando,
  ehNumeroEquipe,
  ehNumeroPamela,
  ehTextoComandoEquipe,
  podeSerPedidoDeAviso,
  sessoesDaVez,
  normalizarInterpretacao,
  numerosEquipe,
  pendentesDaPergunta,
  planejarAvisoSala,
  sessoesNaJanela,
  textoConfirmacaoEquipe,
  type InterpretacaoComando,
  type SessaoCandidata,
} from "./comandoEquipe";

const agora = new Date("2026-12-16T17:00:00Z"); // 14h em SP
const min = (m: number) => new Date(agora.getTime() + m * 60_000);
const sessao = (id: string, nome: string, inicioMin: number, extra: Partial<SessaoCandidata> = {}): SessaoCandidata => ({
  id,
  inicio: min(inicioMin),
  duracaoMin: 45,
  nome,
  telefone: "5511988887777",
  ehOnline: true,
  linkMeet: "https://meet.google.com/abc-defg-hij",
  ...extra,
});
const avisar = (paciente: string | null = null): InterpretacaoComando => ({ acao: "AVISAR_NA_SALA", paciente, opcao: null });
const escolher = (opcao: number | null, paciente: string | null = null): InterpretacaoComando => ({ acao: "ESCOLHER_PACIENTE", paciente, opcao });

describe("filtro antes da IA: pode ser pedido de aviso?", () => {
  const comandos = [
    "a paciente não está na sala",
    "o paciente não está na sala",
    "O Israel não está na sala",
    "a Maria não está na sala",
    "fulana não entrou",
    "avise a Fulana para entrar",
    "chama ela",
    "manda ela entrar",
    "estou esperando a Fulana",
    "estou na sala",
    "já estou na sala",
    "Já tô na sala, avisa ela",
    "avise a paciente que estou na sala",
    "cadê a Ana?",
  ];
  const conversaNormal = ["bom dia", "obrigada", "vou almoçar", "e a avaliação de hoje?", "Ok", "Recebi algum contrato?", "Ela Mandou outro vídeo"];
  it.each(comandos)("passa para a IA: %s", (t) => expect(podeSerPedidoDeAviso(t)).toBe(true));
  it.each(conversaNormal)("conversa normal, silêncio sem IA: %s", (t) => expect(podeSerPedidoDeAviso(t)).toBe(false));
});

describe("só texto pode ser comando da equipe", () => {
  it("texto com conteúdo pode ser comando", () => expect(ehTextoComandoEquipe({ tipo: "text", texto: "avisa ela" })).toBe(true));
  it("áudio, imagem, figurinha, reação, localização, documento, vídeo, botão: nunca", () => {
    for (const tipo of ["audio", "image", "sticker", "reaction", "location", "document", "video", "button", "interactive", "unsupported"]) {
      expect(ehTextoComandoEquipe({ tipo, texto: "" })).toBe(false);
    }
    expect(ehTextoComandoEquipe({ tipo: "button", texto: "Sim" })).toBe(false);
  });
  it("texto vazio: nunca", () => expect(ehTextoComandoEquipe({ tipo: "text", texto: "   " })).toBe(false));
});

describe("números da equipe", () => {
  const env = { WHATSAPP_NUMEROS_EQUIPE: "5511999041127, (11) 98888-7777" };
  it("lista por vírgula, com máscara", () => expect(numerosEquipe(env)).toHaveLength(2));
  it("reconhece o número com e sem o 9º dígito", () => {
    expect(ehNumeroEquipe("5511999041127", env)).toBe(true);
    expect(ehNumeroEquipe("551199041127", env)).toBe(true);
    expect(ehNumeroEquipe("5511988887777", env)).toBe(true);
    expect(ehNumeroEquipe("5511993944786", env)).toBe(false);
    expect(ehNumeroEquipe("5511999041127", {})).toBe(false);
  });
  it("modelo do aviso de sala: padrão desligado", () => {
    expect(avisoSalaModeloAtivo({})).toBe(false);
    expect(avisoSalaModeloAtivo({ WHATSAPP_AVISO_SALA_MODELO_ATIVO: "true" })).toBe(true);
  });
  it("modelo v2 do aviso de sala: padrão desligado", () => {
    expect(avisoSalaV2Ativo({})).toBe(false);
    expect(avisoSalaV2Ativo({ WHATSAPP_AVISO_SALA_V2_ATIVO: "true" })).toBe(true);
  });
  it("número da Pâmela: com e sem o 9º dígito; vazio = ninguém", () => {
    const e = { WHATSAPP_NUMERO_PAMELA: "(11) 99904-1127" };
    expect(ehNumeroPamela("5511999041127", e)).toBe(true);
    expect(ehNumeroPamela("551199041127", e)).toBe(true);
    expect(ehNumeroPamela("5511974947233", e)).toBe(false);
    expect(ehNumeroPamela("5511999041127", {})).toBe(false);
  });
});

describe("interpretação da IA", () => {
  it("saída inválida vira NAO_ENTENDI (nunca age no escuro)", () => {
    expect(normalizarInterpretacao("{").acao).toBe("NAO_ENTENDI");
    expect(normalizarInterpretacao({ acao: "MARCAR" }).acao).toBe("NAO_ENTENDI");
    expect(normalizarInterpretacao('{"acao":"AVISAR_NA_SALA","paciente":" Ana ","opcao":null}')).toMatchObject(avisar("Ana"));
  });
  it("consulta: tipo, nome, data e canceladas", () => {
    expect(
      normalizarInterpretacao({ acao: "CONSULTAR", paciente: null, opcao: null, consulta: "AGENDA_DIA", data: "2026-12-16", incluirCanceladas: false })
    ).toEqual({ acao: "CONSULTAR", paciente: null, opcao: null, consulta: "AGENDA_DIA", data: "2026-12-16", incluirCanceladas: false, atrasoMin: null });
    expect(
      normalizarInterpretacao({ acao: "CONSULTAR", paciente: "Ana", opcao: null, consulta: "SESSAO_PACIENTE", data: "amanhã", incluirCanceladas: true })
    ).toMatchObject({ consulta: "SESSAO_PACIENTE", paciente: "Ana", data: null, incluirCanceladas: true });
  });
  it("consulta sem tipo válido vira NAO_ENTENDI; campos de consulta só valem para CONSULTAR", () => {
    expect(normalizarInterpretacao({ acao: "CONSULTAR", paciente: "Ana", opcao: null, consulta: "CANCELAR", data: null }).acao).toBe("NAO_ENTENDI");
    expect(
      normalizarInterpretacao({ acao: "PEDIDO_ACAO", paciente: "Ana", opcao: null, consulta: "AGENDA_DIA", data: "2026-12-16", incluirCanceladas: true })
    ).toEqual({ acao: "PEDIDO_ACAO", paciente: "Ana", opcao: null, consulta: null, data: null, incluirCanceladas: false, atrasoMin: null });
  });
  it("CONSULTAR e PEDIDO_ACAO nunca viram envio de aviso de sala", () => {
    const hoje = [sessao("a", "Ana Souza", 5)];
    for (const acao of ["CONSULTAR", "PEDIDO_ACAO"] as const) {
      expect(decidirComando({ interpretacao: { acao, paciente: "Ana", opcao: null }, agora, hoje, pendentes: null }).tipo).toBe("NAO_ENTENDI");
    }
  });
});

describe("nome e janela", () => {
  it("palavras inteiras, sem acento", () => {
    expect(casaNome("Ana", "Ana Paula Souza")).toBe(true);
    expect(casaNome("ana souza", "Ana Paula Souza")).toBe(true);
    expect(casaNome("Ana", "Anabela Lima")).toBe(false);
    expect(casaNome("Fátima", "Fatima Rocha")).toBe(true);
    expect(casaNome("a paciente", "Ana")).toBe(false);
  });
  it("em andamento ou começando em até 15 min", () => {
    const lista = [sessao("a", "Já acabou", -50), sessao("b", "Em andamento", -30), sessao("c", "Daqui a 10", 10), sessao("d", "Daqui a 20", 20)];
    expect(sessoesNaJanela(lista, agora).map((s) => s.id).sort()).toEqual(["b", "c"]);
  });
  it("sessão da vez: começou há até 20 min (atraso) ou começa em até 15 min tem prioridade", () => {
    expect(sessoesDaVez([sessao("a", "A", -20)], agora).map((s) => s.id)).toEqual(["a"]);
    expect(sessoesDaVez([sessao("a", "A", 15)], agora).map((s) => s.id)).toEqual(["a"]);
    expect(sessoesDaVez([sessao("a", "A", 16)], agora)).toEqual([]);
    // começou há 30 min e não terminou: ainda vale, se não houver outra mais perto
    expect(sessoesDaVez([sessao("a", "A", -30)], agora).map((s) => s.id)).toEqual(["a"]);
    // sessões coladas: a que começa agora ganha da que está no fim
    expect(sessoesDaVez([sessao("a", "A", -40), sessao("b", "B", 5)], agora).map((s) => s.id)).toEqual(["b"]);
    expect(sessoesDaVez([sessao("a", "A", -25), sessao("b", "B", -2)], agora).map((s) => s.id)).toEqual(["b"]);
  });
});

describe("decidirComando", () => {
  it("pedido não entendido → NAO_ENTENDI, nada enviado", () => {
    expect(decidirComando({ interpretacao: { acao: "NAO_ENTENDI", paciente: null, opcao: null }, agora, hoje: [sessao("a", "Ana", 0)], pendentes: null })).toEqual({ tipo: "NAO_ENTENDI" });
  });

  it("uma sessão agora → envia para ela", () => {
    const hoje = [sessao("a", "Ana Souza", 5), sessao("b", "Bia Lima", 60)];
    const d = decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null });
    expect(d).toMatchObject({ tipo: "ENVIAR", sessao: { id: "a" } });
  });

  it("nenhuma sessão agora → pergunta com as do dia, sem enviar", () => {
    const hoje = [sessao("b", "Bia Lima", 60), sessao("c", "Carla Dias", 120)];
    const d = decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null });
    expect(d.tipo).toBe("PERGUNTAR");
    if (d.tipo !== "PERGUNTAR") return;
    expect(d.candidatos.map((s) => s.id)).toEqual(["b", "c"]);
    expect(d.texto).toContain("Não encontrei sessão em andamento nem nos próximos 15 minutos. Qual paciente devo avisar?");
    expect(d.texto).toContain("1) Bia Lima — 15h");
    expect(d.texto).toContain("2) Carla Dias — 16h");
  });

  it("nenhuma sessão no resto do dia → responde sem lista e sem pergunta pendente", () => {
    const d = decidirComando({ interpretacao: avisar(), agora, hoje: [], pendentes: null });
    expect(d).toEqual({ tipo: "PERGUNTAR", texto: "Não há mais sessões hoje. Não enviei nada.", candidatos: [] });
  });

  it("mais de uma sessão agora → pergunta qual", () => {
    const hoje = [sessao("a", "Ana Souza", -10), sessao("b", "Bia Lima", 10)];
    const d = decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null });
    expect(d).toMatchObject({ tipo: "PERGUNTAR", candidatos: [{ id: "a" }, { id: "b" }] });
  });

  it("mais de uma sessão agora, mas a equipe citou o nome → envia para a citada", () => {
    const hoje = [sessao("a", "Ana Souza", -10), sessao("b", "Bia Lima", 10)];
    expect(decidirComando({ interpretacao: avisar("Bia"), agora, hoje, pendentes: null })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "b" } });
  });

  it("nome citado só com sessão mais tarde hoje (uma só) → envia para ela", () => {
    const hoje = [sessao("a", "Ana Souza", 5), sessao("b", "Bia Lima", 90)];
    const d = decidirComando({ interpretacao: avisar("Bia"), agora, hoje, pendentes: null });
    expect(d).toMatchObject({ tipo: "ENVIAR", sessao: { id: "b" } });
  });

  it("nome com duas sessões hoje: prioridade para a da vez", () => {
    const hoje = [sessao("a", "Maria Souza", -5), sessao("b", "Maria Lima", 120)];
    expect(decidirComando({ interpretacao: avisar("Maria"), agora, hoje, pendentes: null })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "a" } });
  });

  it("nome com duas sessões mais tarde, nenhuma da vez → pergunta qual", () => {
    const hoje = [sessao("x", "Ana Souza", 0), sessao("a", "Maria Souza", 60), sessao("b", "Maria Lima", 120)];
    const d = decidirComando({ interpretacao: avisar("Maria"), agora, hoje, pendentes: null });
    expect(d).toMatchObject({ tipo: "PERGUNTAR", candidatos: [{ id: "a" }, { id: "b" }] });
  });

  it("nome que não existe hoje → pergunta com as sessões da vez", () => {
    const hoje = [sessao("a", "Ana Souza", 0), sessao("b", "Bia Lima", 120)];
    const d = decidirComando({ interpretacao: avisar("Carla"), agora, hoje, pendentes: null });
    expect(d).toMatchObject({ tipo: "PERGUNTAR", candidatos: [{ id: "a" }] });
    if (d.tipo === "PERGUNTAR") expect(d.texto).toContain('Não encontrei "Carla" nas sessões de hoje.');
  });

  it("caso de 11/12: sessão começou há 10 min, \"o Israel não está na sala\" → envia", () => {
    const hoje = [sessao("i", "Israel Lopes teste", -10)];
    expect(decidirComando({ interpretacao: avisar("Israel"), agora, hoje, pendentes: null })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "i" } });
    expect(decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "i" } });
  });

  it("paciente atrasada há 20 min ainda vale", () => {
    const hoje = [sessao("a", "Ana Souza", -20), sessao("b", "Bia Lima", 120)];
    expect(decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "a" } });
  });

  it("sessões coladas: às 14h40 chama a das 14h45, não a das 14h", () => {
    const hoje = [sessao("a", "Ana Souza", -40), sessao("b", "Bia Lima", 5)];
    expect(decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "b" } });
  });

  it("nome que não casa com a sessão de agora → pergunta (nunca envia para outra)", () => {
    const hoje = [sessao("a", "Ana Souza", 5)];
    const d = decidirComando({ interpretacao: avisar("Carla"), agora, hoje, pendentes: null });
    expect(d.tipo).toBe("PERGUNTAR");
  });

  it("sessão única sem telefone → avisa a equipe e não envia", () => {
    const hoje = [sessao("a", "Ana Souza", 5, { telefone: null })];
    const d = decidirComando({ interpretacao: avisar(), agora, hoje, pendentes: null });
    expect(d).toEqual({ tipo: "PERGUNTAR", texto: "Ana Souza não tem telefone válido no cadastro. Não enviei nada.", candidatos: [] });
  });

  it("resposta à pergunta: número da opção", () => {
    const pendentes = [sessao("a", "Ana Souza", 60), sessao("b", "Bia Lima", 90)];
    expect(decidirComando({ interpretacao: escolher(2), agora, hoje: pendentes, pendentes })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "b" } });
    expect(decidirComando({ interpretacao: escolher(3), agora, hoje: pendentes, pendentes })).toMatchObject({ tipo: "PERGUNTAR" });
  });

  it("resposta à pergunta: nome", () => {
    const pendentes = [sessao("a", "Ana Souza", 60), sessao("b", "Bia Lima", 90)];
    expect(decidirComando({ interpretacao: escolher(null, "Ana"), agora, hoje: pendentes, pendentes })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "a" } });
  });

  it("resposta sem pergunta pendente → NAO_ENTENDI", () => {
    expect(decidirComando({ interpretacao: escolher(1), agora, hoje: [sessao("a", "Ana", 0)], pendentes: null })).toEqual({ tipo: "NAO_ENTENDI" });
  });

  it("duas pacientes com o mesmo nome → pergunta", () => {
    const hoje = [sessao("a", "Ana Souza", -10), sessao("b", "Ana Lima", 10)];
    expect(decidirComando({ interpretacao: avisar("Ana"), agora, hoje, pendentes: null })).toMatchObject({ tipo: "PERGUNTAR", candidatos: [{ id: "a" }, { id: "b" }] });
  });
});

describe("pergunta pendente", () => {
  const hoje = [sessao("a", "Ana Souza", 60), sessao("b", "Bia Lima", 90)];
  const pergunta = { criadoEm: min(-5), candidatos: ["b", "a"] };
  it("na ordem listada, se o estado for pendente e dentro de 30 min", () => {
    expect(pendentesDaPergunta({ estado: ESTADO_COMANDO_PENDENTE, pergunta, agora, hoje })?.map((s) => s.id)).toEqual(["b", "a"]);
    expect(pendentesDaPergunta({ estado: "aberta", pergunta, agora, hoje })).toBeNull();
    expect(pendentesDaPergunta({ estado: ESTADO_COMANDO_PENDENTE, pergunta: { ...pergunta, criadoEm: min(-31) }, agora, hoje })).toBeNull();
  });
  it("sessão cancelada depois da pergunta: a opção não envia", () => {
    const pendentes = pendentesDaPergunta({ estado: ESTADO_COMANDO_PENDENTE, pergunta, agora, hoje: [hoje[0]] });
    const d = decidirComando({ interpretacao: escolher(1), agora, hoje: [hoje[0]], pendentes });
    expect(d.tipo).toBe("PERGUNTAR");
    if (d.tipo === "PERGUNTAR") expect(d.texto).toContain("A opção 1 saiu da agenda.");
  });
});

describe("aviso à paciente", () => {
  it("janela aberta, online: texto livre com o link", () => {
    const p = planejarAvisoSala({ sessao: sessao("a", "Ana Souza", 0), janelaAberta: true, modeloAtivo: false });
    expect(p).toEqual({
      via: "livre",
      texto: "Olá, Ana! A Dra. já está na sala te esperando 😊\n\nLink da sessão: https://meet.google.com/abc-defg-hij",
      semLink: false,
    });
  });

  it("janela aberta, presencial: só o texto", () => {
    const p = planejarAvisoSala({ sessao: sessao("a", "Ana Souza", 0, { ehOnline: false }), janelaAberta: true, modeloAtivo: false });
    expect(p).toMatchObject({ via: "livre", texto: "Olá, Ana! A Dra. já está na sala te esperando 😊", semLink: false });
  });

  it("janela fechada e modelo desligado: não envia", () => {
    expect(planejarAvisoSala({ sessao: sessao("a", "Ana", 0), janelaAberta: false, modeloAtivo: false }).via).toBe("nao_enviar");
  });

  it("janela fechada e modelo ativo: botão com o código do Meet; sem link no padrão → variante sem link", () => {
    expect(planejarAvisoSala({ sessao: sessao("a", "Ana Souza", 0), janelaAberta: false, modeloAtivo: true })).toMatchObject({
      via: "modelo",
      template: TEMPLATE_AVISO_SALA,
      parametros: ["Ana"],
      sufixoBotaoUrl: "abc-defg-hij",
      // Histórico igual ao corpo aprovado na Meta.
      texto:
        "Olá, Ana! A Dra. Pâmela já está na sala te esperando 😊.\n\nToque no botão abaixo para entrar na sessão.\n[botão Entrar na Sessão: https://meet.google.com/abc-defg-hij]",
    });
    expect(planejarAvisoSala({ sessao: sessao("a", "Ana", 0, { linkMeet: "https://zoom.us/x" }), janelaAberta: false, modeloAtivo: true })).toMatchObject({
      via: "modelo",
      template: TEMPLATE_AVISO_SALA_SEM_LINK,
      sufixoBotaoUrl: null,
      semLink: true,
    });
  });

  it("modelo antigo (pedido da Pâmela): o histórico grava o corpo com o nome dela", () => {
    expect(planejarAvisoSala({ sessao: sessao("a", "Ana", 0, { ehOnline: false }), janelaAberta: false, modeloAtivo: true })).toMatchObject({
      template: TEMPLATE_AVISO_SALA_SEM_LINK,
      texto: "Olá, Ana! A Dra. Pâmela já está na sala te esperando 😊",
    });
  });

  it("janela fechada, pedido de outra profissional, v2 desligado: não envia (mesmo com o modelo antigo ativo)", () => {
    for (const modeloAtivo of [true, false]) {
      expect(
        planejarAvisoSala({ sessao: sessao("a", "Ana", 0), janelaAberta: false, modeloAtivo, pedidoDaPamela: false, modeloV2Ativo: false })
      ).toMatchObject({ via: "nao_enviar", respostaEquipe: TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL });
    }
  });

  it("janela aberta, pedido de outra profissional: texto livre normal", () => {
    expect(planejarAvisoSala({ sessao: sessao("a", "Ana", 0), janelaAberta: true, modeloAtivo: false, pedidoDaPamela: false })).toMatchObject({
      via: "livre",
    });
  });

  it("janela fechada e v2 ativo: modelos _v2 sem nome, para qualquer profissional (mesmo com o antigo desligado)", () => {
    for (const pedidoDaPamela of [true, false]) {
      expect(
        planejarAvisoSala({ sessao: sessao("a", "Ana Souza", 0), janelaAberta: false, modeloAtivo: false, modeloV2Ativo: true, pedidoDaPamela })
      ).toMatchObject({
        via: "modelo",
        template: TEMPLATE_AVISO_SALA_V2,
        parametros: ["Ana"],
        sufixoBotaoUrl: "abc-defg-hij",
        texto:
          "Olá, Ana! A Dra. já está na sala te esperando 😊\n\n👇 Toque no botão abaixo para acessar.\n[botão Entrar na sessão: https://meet.google.com/abc-defg-hij]",
      });
      expect(
        planejarAvisoSala({ sessao: sessao("a", "Ana", 0, { ehOnline: false }), janelaAberta: false, modeloAtivo: true, modeloV2Ativo: true, pedidoDaPamela })
      ).toMatchObject({ via: "modelo", template: TEMPLATE_AVISO_SALA_SEM_LINK_V2, texto: "Olá, Ana! A Dra. já está na sala te esperando 😊" });
    }
  });

  it("resposta à equipe", () => {
    const livre = planejarAvisoSala({ sessao: sessao("a", "Ana Souza", 0), janelaAberta: true, modeloAtivo: false });
    if (livre.via === "nao_enviar") throw new Error();
    expect(textoConfirmacaoEquipe("Ana Souza", livre)).toBe("Avisei Ana Souza ✅");
    const semLink = planejarAvisoSala({ sessao: sessao("a", "Ana", 0, { linkMeet: null }), janelaAberta: true, modeloAtivo: false });
    if (semLink.via === "nao_enviar") throw new Error();
    expect(textoConfirmacaoEquipe("Ana", semLink)).toContain("sem o link do Meet");
  });
});

// ---------------------------------------------------------------- aviso de atraso (§10.32)

describe("aviso de atraso: filtro e interpretação", () => {
  it.each(["Avise a Paula, por favor, que estou atrasada 10 minutos", "avisa a próxima que vou atrasar uns 15 min", "diz pra Paula que atraso 10"])(
    "passa para a IA: %s",
    (t) => expect(podeSerPedidoDeAviso(t)).toBe(true)
  );
  it("cumprimento continua em silêncio", () => expect(podeSerPedidoDeAviso("Bom dia, Israel!")).toBe(false));
  it("atrasoMin só vale para AVISAR_ATRASO, de 1 a 180", () => {
    expect(normalizarInterpretacao({ acao: "AVISAR_ATRASO", paciente: "Paula", opcao: null, atrasoMin: 10 })).toMatchObject({ acao: "AVISAR_ATRASO", paciente: "Paula", atrasoMin: 10 });
    expect(normalizarInterpretacao({ acao: "AVISAR_ATRASO", paciente: null, opcao: null, atrasoMin: 0 }).atrasoMin).toBeNull();
    expect(normalizarInterpretacao({ acao: "AVISAR_ATRASO", paciente: null, opcao: null, atrasoMin: 500 }).atrasoMin).toBeNull();
    expect(normalizarInterpretacao({ acao: "AVISAR_NA_SALA", paciente: null, opcao: null, atrasoMin: 10 }).atrasoMin).toBeNull();
  });
  it("AVISAR_ATRASO nunca vira aviso de sala", () => {
    const i: InterpretacaoComando = { acao: "AVISAR_ATRASO", paciente: "Ana", opcao: null, atrasoMin: 10 };
    expect(decidirComando({ interpretacao: i, agora, hoje: [sessao("a", "Ana Souza", 5)], pendentes: null }).tipo).toBe("NAO_ENTENDI");
  });
});

describe("aviso de atraso: tempo e texto", () => {
  it.each([
    [10, "10 minutos"],
    [1, "1 minuto"],
    [60, "1 hora"],
    [90, "1 hora e 30 minutos"],
    [120, "2 horas"],
  ])("%i min → %s", (m, t) => expect(textoTempoAtraso(m)).toBe(t));

  it.each([
    ["10", 10],
    ["10 min", 10],
    ["uns 15", 15],
    ["15 minutos", 15],
    ["meia hora", 30],
    ["1h30", 90],
    ["uma hora e meia", 90],
    ["1 hora", 60],
    ["quinze", 15],
    ["vinte e cinco", 25],
  ])("minutos em \"%s\" → %i", (t, m) => expect(minutosDoTexto(t)).toBe(m));
  it.each(["não sei", "ok", "a Ana", "0", "500"])("sem tempo válido: %s", (t) => expect(minutosDoTexto(t)).toBeNull());

  it("novo horário = início + atraso, em SP", () => {
    expect(novoHorarioAtraso(min(0), 15)).toBe("14h15");
    expect(novoHorarioAtraso(min(0), 60)).toBe("15h");
  });

  it("texto igual ao corpo do modelo aviso_atraso", () => {
    expect(textoAvisoAtraso("Paula Souza", "10 minutos", "14h10")).toBe(
      "Olá, Paula! 😊\n\nA Dra. está com cerca de 10 minutos de atraso. A sua sessão vai começar às 14h10.\n\nObrigada pela compreensão! 💜"
    );
  });
  it("texto não fala de consultório nem equipe", () => {
    expect(textoAvisoAtraso("Paula", "10 minutos", "14h10")).not.toMatch(/consult[oó]rio|equipe|cl[ií]nica/i);
  });
});

describe("aviso de atraso: planejar envio", () => {
  const s = sessao("p", "Paula Souza", 0);
  it("janela aberta → texto livre", () => {
    expect(planejarAvisoAtraso({ sessao: s, atrasoMin: 10, janelaAberta: true, modeloAtivo: false })).toEqual({
      via: "livre",
      texto: textoAvisoAtraso("Paula Souza", "10 minutos", "14h10"),
    });
  });
  it("janela fechada e modelo ligado → aviso_atraso com nome, tempo e novo horário", () => {
    expect(planejarAvisoAtraso({ sessao: s, atrasoMin: 15, janelaAberta: false, modeloAtivo: true })).toEqual({
      via: "modelo",
      template: TEMPLATE_AVISO_ATRASO,
      parametros: ["Paula", "15 minutos", "14h15"],
      texto: textoAvisoAtraso("Paula Souza", "15 minutos", "14h15"),
    });
  });
  it("janela fechada e modelo desligado → não envia, pede ligação", () => {
    expect(planejarAvisoAtraso({ sessao: s, atrasoMin: 10, janelaAberta: false, modeloAtivo: false })).toMatchObject({
      via: "nao_enviar",
      respostaEquipe: "A conversa com Paula está fechada, avise por ligação.",
    });
  });
  it("WHATSAPP_AVISO_ATRASO_MODELO_ATIVO: padrão desligado", () => {
    expect(avisoAtrasoModeloAtivo({})).toBe(false);
    expect(avisoAtrasoModeloAtivo({ WHATSAPP_AVISO_ATRASO_MODELO_ATIVO: "true" })).toBe(true);
  });
});

describe("aviso de atraso: nome da profissional", () => {
  const env = { WHATSAPP_NUMERO_PAMELA: "5511999041127", WHATSAPP_NUMERO_JUBA: "5511974947233" };
  it("Pâmela, Juba ou ninguém", () => {
    expect(nomeProfissional("5511999041127", env)).toBe("Pâmela");
    expect(nomeProfissional("551199041127", env)).toBe("Pâmela"); // sem o 9º dígito
    expect(nomeProfissional("5511974947233", env)).toBe("Juba");
    expect(nomeProfissional("5511900000000", env)).toBeNull();
  });
});

describe("aviso de atraso: quem avisar", () => {
  const P = "Pâmela";
  it("com nome e sessão próxima (a seguir) → envia", () => {
    const d = decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("p", "Paula Souza", 30), sessao("c", "Ciclana", 10)], profissional: P });
    expect(d).toMatchObject({ tipo: "ENVIAR", sessao: { id: "p" } });
  });
  it("com nome e sessão em andamento → envia", () => {
    const d = decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("p", "Paula Souza", -30)], profissional: P });
    expect(d).toMatchObject({ tipo: "ENVIAR", sessao: { id: "p" } });
  });
  it("com nome: duas pacientes diferentes → pergunta qual (nome + horário)", () => {
    const d = decidirAvisoAtraso({
      paciente: "Paula",
      agora,
      hoje: [sessao("p1", "Paula Souza", 15, { pacienteId: "x" }), sessao("p2", "Paula Lima", 60, { pacienteId: "y" })],
      profissional: P,
    });
    expect(d.tipo).toBe("PERGUNTAR");
    if (d.tipo !== "PERGUNTAR") return;
    expect(d.sugestao).toBe(false);
    expect(d.texto).toBe('Pâmela, há mais de uma paciente com "Paula" hoje. Qual paciente devo avisar?\n1) Paula Souza — 14h15\n2) Paula Lima — 15h\nResponda com o número ou o nome.');
  });
  it("com nome e duas sessões da mesma paciente → avisa a mais próxima", () => {
    const d = decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("p2", "Paula Souza", 90, { pacienteId: "x" }), sessao("p1", "Paula Souza", 10, { pacienteId: "x" })] });
    expect(d).toMatchObject({ tipo: "ENVIAR", sessao: { id: "p1" } });
  });
  it("paciente sem sessão hoje → sugere a próxima", () => {
    const d = decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("c", "Ciclana Silva", 15)], profissional: P });
    expect(d).toMatchObject({
      tipo: "PERGUNTAR",
      sugestao: true,
      texto: "Pâmela, Paula não tem sessão hoje. A próxima é Ciclana, às 14h15. Devo enviar o aviso para Ciclana?",
      candidatos: [{ id: "c" }],
    });
  });
  it("paciente com sessão longe (mais de 2 h) → diz o horário e sugere a próxima", () => {
    const d = decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("p", "Paula Souza", 180), sessao("c", "Ciclana Silva", 15)], profissional: "Juba" });
    expect(d).toMatchObject({
      tipo: "PERGUNTAR",
      sugestao: true,
      texto: "Juba, a sessão de Paula é só às 17h. A próxima é Ciclana, às 14h15. Devo enviar o aviso para Ciclana?",
    });
  });
  it("paciente sem sessão e nenhuma outra próxima → só responde", () => {
    const d = decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("c", "Ciclana Silva", 300)], profissional: P });
    expect(d).toEqual({ tipo: "RESPONDER", texto: "Pâmela, Paula não tem sessão hoje. Não tem nenhuma outra sessão nas próximas horas." });
  });
  it("sem nome → a próxima sessão do dia (a que começou há até 20 min conta)", () => {
    const hoje = [sessao("andamento", "Ana", -40), sessao("espera", "Bia", -10), sessao("depois", "Carla", 30)];
    expect(decidirAvisoAtraso({ paciente: null, agora, hoje })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "espera" } });
  });
  it("sem nome e duas no mesmo horário → pergunta qual", () => {
    const d = decidirAvisoAtraso({ paciente: null, agora, hoje: [sessao("a", "Ana", 15), sessao("b", "Bia", 15)], profissional: P });
    expect(d).toMatchObject({ tipo: "PERGUNTAR", sugestao: false, candidatos: [{ id: "a" }, { id: "b" }] });
  });
  it("sem nome e nada nas próximas 2 h → \"não tem nenhuma sessão nas próximas horas\"", () => {
    expect(decidirAvisoAtraso({ paciente: null, agora, hoje: [sessao("a", "Ana", 200)], profissional: P })).toEqual({
      tipo: "RESPONDER",
      texto: "Pâmela, não tem nenhuma sessão nas próximas horas.",
    });
  });
  it("sem telefone → não envia", () => {
    expect(decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("p", "Paula Souza", 10, { telefone: null })] })).toEqual({
      tipo: "RESPONDER",
      texto: "Paula Souza não tem telefone válido no cadastro. Não enviei nada.",
    });
  });
});

describe("aviso de atraso: resposta à pergunta", () => {
  it.each(["sim", "Sim!", "pode", "isso", "avisa", "pode avisar", "sim, pode avisar", "isso mesmo", "ok"])("\"%s\" → SIM", (t) =>
    expect(respostaSimNao(t)).toBe("SIM")
  );
  it.each(["não", "nao", "Não, obrigada", "não precisa", "n"])("\"%s\" → NAO", (t) => expect(respostaSimNao(t)).toBe("NAO"));
  it.each(["não, avisa a Bia", "a Bia", "2", "obrigada", "Bom dia, Israel!"])("\"%s\" → segue para a IA", (t) => expect(respostaSimNao(t)).toBeNull());

  const pendentes = [sessao("c", "Ciclana Silva", 15)];
  const hoje = [sessao("c", "Ciclana Silva", 15), sessao("b", "Bia Lima", 30)];
  it("outro nome → refaz a conferência com o nome novo", () => {
    const d = decidirRespostaAtraso({ interpretacao: escolher(null, "Bia"), pendentes, agora, hoje });
    expect(d).toMatchObject({ tipo: "ENVIAR", sessao: { id: "b" } });
  });
  it("outro nome sem sessão próxima → nova sugestão", () => {
    const d = decidirRespostaAtraso({ interpretacao: escolher(null, "Zuleica"), pendentes, agora, hoje, profissional: "Pâmela" });
    expect(d).toMatchObject({ tipo: "PERGUNTAR", sugestao: true, texto: expect.stringContaining("Pâmela, Zuleica não tem sessão hoje.") });
  });
  it("número da opção → essa sessão", () => {
    expect(decidirRespostaAtraso({ interpretacao: escolher(1), pendentes, agora, hoje })).toMatchObject({ tipo: "ENVIAR", sessao: { id: "c" } });
  });
  it("pergunta do atraso expira em 15 min", () => {
    const pergunta = { criadoEm: min(-16), candidatos: ["c"], validadeMs: 15 * 60_000 };
    expect(pendentesDaPergunta({ estado: ESTADO_COMANDO_PENDENTE, pergunta, agora, hoje })).toBeNull();
    expect(pendentesDaPergunta({ estado: ESTADO_COMANDO_PENDENTE, pergunta: { ...pergunta, criadoEm: min(-14) }, agora, hoje })).toHaveLength(1);
  });
});

describe("aviso de atraso: regra das 24h", () => {
  it("é saída automática: não conta como humano e não cala a IA", () => {
    expect(TIPOS_SAIDA_AUTOMATICA.has("aviso_atraso")).toBe(true);
    expect(
      houveMensagemHumanaRecente([{ direcao: "saida", respondidaPorIa: false, criadoEm: min(-5), tipo: "aviso_atraso" }], agora)
    ).toBe(false);
  });
});

describe("aviso de atraso: frases neutras e informe sem pedido", () => {
  it("frases sem artigo antes do nome", () => {
    expect(planejarAvisoAtraso({ sessao: sessao("p", "Paula Souza", 0), atrasoMin: 10, janelaAberta: false, modeloAtivo: false })).toMatchObject({
      respostaEquipe: "A conversa com Paula está fechada, avise por ligação.",
    });
    expect(decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("c", "Ciclana Silva", 15)] })).toMatchObject({
      texto: "Paula não tem sessão hoje. A próxima é Ciclana, às 14h15. Devo enviar o aviso para Ciclana?",
    });
    expect(decidirAvisoAtraso({ paciente: "Paula", agora, hoje: [sessao("p", "Paula", 180), sessao("c", "Ciclana", 15)] })).toMatchObject({
      texto: "A sessão de Paula é só às 17h. A próxima é Ciclana, às 14h15. Devo enviar o aviso para Ciclana?",
    });
    expect(decidirAvisoAtraso({ paciente: null, agora, hoje: [] })).toEqual({ tipo: "RESPONDER", texto: "Não tem nenhuma sessão nas próximas horas." });
  });
  it("\"estou atrasada\" sem pedido: oferece avisar a próxima paciente", () => {
    expect(decidirInformeAtraso({ agora, hoje: [sessao("a", "Ana", -40), sessao("c", "Ciclana Silva", 15)], profissional: "Pâmela" })).toEqual({
      tipo: "PERGUNTAR",
      texto: "Pâmela, quer que eu avise a próxima paciente, Ciclana (14h15)?",
      candidatos: [expect.objectContaining({ id: "c" })],
      sugestao: true,
    });
  });
  it("\"estou atrasada\" sem sessão próxima: silêncio", () => {
    expect(decidirInformeAtraso({ agora, hoje: [sessao("c", "Ciclana", 200)], profissional: "Pâmela" })).toEqual({ tipo: "SILENCIO" });
    expect(decidirInformeAtraso({ agora, hoje: [sessao("c", "Ciclana", 15, { telefone: null })] })).toEqual({ tipo: "SILENCIO" });
  });
  it("INFORMAR_ATRASO guarda o tempo e nunca vira aviso de sala", () => {
    expect(normalizarInterpretacao({ acao: "INFORMAR_ATRASO", paciente: null, opcao: null, atrasoMin: 10 })).toMatchObject({ acao: "INFORMAR_ATRASO", atrasoMin: 10 });
    const i: InterpretacaoComando = { acao: "INFORMAR_ATRASO", paciente: null, opcao: null, atrasoMin: 10 };
    expect(decidirComando({ interpretacao: i, agora, hoje: [sessao("a", "Ana", 5)], pendentes: null }).tipo).toBe("NAO_ENTENDI");
  });
});
