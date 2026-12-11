import { describe, expect, it } from "vitest";
import {
  ESTADO_COMANDO_PENDENTE,
  TEMPLATE_AVISO_SALA,
  TEMPLATE_AVISO_SALA_SEM_LINK,
  avisoSalaModeloAtivo,
  casaNome,
  decidirComando,
  ehNumeroEquipe,
  ehTextoComandoEquipe,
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
});

describe("interpretação da IA", () => {
  it("saída inválida vira NAO_ENTENDI (nunca age no escuro)", () => {
    expect(normalizarInterpretacao("{").acao).toBe("NAO_ENTENDI");
    expect(normalizarInterpretacao({ acao: "MARCAR" }).acao).toBe("NAO_ENTENDI");
    expect(normalizarInterpretacao('{"acao":"AVISAR_NA_SALA","paciente":" Ana ","opcao":null}')).toEqual(avisar("Ana"));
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
    expect(sessoesNaJanela(lista, agora).map((s) => s.id)).toEqual(["b", "c"]);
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

  it("nome citado sem sessão agora (só mais tarde) → pergunta, não envia", () => {
    const hoje = [sessao("a", "Ana Souza", 5), sessao("b", "Bia Lima", 90)];
    const d = decidirComando({ interpretacao: avisar("Bia"), agora, hoje, pendentes: null });
    expect(d).toMatchObject({ tipo: "PERGUNTAR", candidatos: [{ id: "b" }] });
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
      texto: "Olá, Ana! A Dra. Pâmela já está na sala te esperando 😊\n\nLink da sessão: https://meet.google.com/abc-defg-hij",
      semLink: false,
    });
  });

  it("janela aberta, presencial: só o texto", () => {
    const p = planejarAvisoSala({ sessao: sessao("a", "Ana Souza", 0, { ehOnline: false }), janelaAberta: true, modeloAtivo: false });
    expect(p).toMatchObject({ via: "livre", texto: "Olá, Ana! A Dra. Pâmela já está na sala te esperando 😊", semLink: false });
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
    });
    expect(planejarAvisoSala({ sessao: sessao("a", "Ana", 0, { linkMeet: "https://zoom.us/x" }), janelaAberta: false, modeloAtivo: true })).toMatchObject({
      via: "modelo",
      template: TEMPLATE_AVISO_SALA_SEM_LINK,
      sufixoBotaoUrl: null,
      semLink: true,
    });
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
