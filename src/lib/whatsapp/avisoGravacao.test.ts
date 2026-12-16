import { describe, expect, it } from "vitest";
import {
  destinatarioPermitidoAvisoGravacao,
  escolherSessaoGravada,
  extrairPastaIdDrive,
  flagsAvisoGravacao,
  horarioNoNomeArquivo,
  janelaGravacao,
  nomeArquivoConfereComSessao,
  numeroNoNomeArquivo,
  planejarAvisoGravacao,
  rotuloSessaoGravada,
  type SessaoGravada,
} from "./avisoGravacao";
import { TIPOS_SAIDA_AUTOMATICA, houveMensagemHumanaRecente } from "@/lib/ia/leadRegras";

const PASTA = "1AbC_dEf-GhIjKlMnOpQ";

function sessao(extra: Partial<SessaoGravada> = {}): SessaoGravada {
  return {
    id: "ag1",
    inicio: new Date("2026-12-15T17:00:00Z"), // 14h em SP
    numeroSessao: 7,
    totalPacote: 12,
    avisoGravacaoEnviadoEm: null,
    paciente: { nome: "Ana Maria Souza", telefone: "(11) 98888-7777" },
    tipoSessao: { nome: "Online", ehAtendimentoUnico: false },
    ...extra,
  };
}

describe("flagsAvisoGravacao", () => {
  it("padrão: desligado e somente teste", () => {
    expect(flagsAvisoGravacao({})).toEqual({ ativo: false, somenteTeste: true });
  });
  it("só 'true' liga; só 'false' libera para todas", () => {
    expect(flagsAvisoGravacao({ WHATSAPP_AVISO_GRAVACAO_ATIVO: "1" }).ativo).toBe(false);
    expect(flagsAvisoGravacao({ WHATSAPP_AVISO_GRAVACAO_ATIVO: "true", WHATSAPP_AVISO_GRAVACAO_SOMENTE_TESTE: "false" })).toEqual({
      ativo: true,
      somenteTeste: false,
    });
  });
  it("somente teste: só números da lista", () => {
    const teste = new Set(["5511988887777"]);
    expect(destinatarioPermitidoAvisoGravacao("5511988887777", true, teste)).toBe(true);
    expect(destinatarioPermitidoAvisoGravacao("5511977776666", true, teste)).toBe(false);
    expect(destinatarioPermitidoAvisoGravacao("5511977776666", false, teste)).toBe(true);
  });
});

describe("extrairPastaIdDrive", () => {
  it("lê os formatos cadastrados", () => {
    expect(extrairPastaIdDrive(`https://drive.google.com/drive/folders/${PASTA}`)).toBe(PASTA);
    expect(extrairPastaIdDrive(`https://drive.google.com/drive/folders/${PASTA}?usp=drive_link`)).toBe(PASTA);
    expect(extrairPastaIdDrive(`https://drive.google.com/open?id=${PASTA}&usp=drive_fs`)).toBe(PASTA);
  });
  it("vazio ou sem id → null", () => {
    expect(extrairPastaIdDrive(null)).toBeNull();
    expect(extrairPastaIdDrive("https://drive.google.com/")).toBeNull();
  });
});

const GRAVACAO_REAL = "Amanda Ribeiro (5 12) ✅ - 2026 12 15 11 49 GMT-03 00 - Recording";
const ANOTACOES_REAL = "Amanda Ribeiro (5 12) ✅ - 2026 12 15 11 49 GMT-03 00 - Anotações do Gemini";

describe("horarioNoNomeArquivo", () => {
  it("lê o formato do Drive (/ e : viram espaço), com o fuso", () => {
    expect(horarioNoNomeArquivo(GRAVACAO_REAL)?.toISOString()).toBe("2026-12-15T14:49:00.000Z");
    expect(horarioNoNomeArquivo(ANOTACOES_REAL)?.toISOString()).toBe("2026-12-15T14:49:00.000Z");
  });
  it("também com / e :, e sem fuso (= São Paulo)", () => {
    expect(horarioNoNomeArquivo("Ana Souza (7/12) - 2026/12/15 14:00 GMT-03:00 - Recording")?.toISOString()).toBe("2026-12-15T17:00:00.000Z");
    expect(horarioNoNomeArquivo("Ana Souza (7/12) (2026-12-15 14:00)")?.toISOString()).toBe("2026-12-15T17:00:00.000Z");
  });
  it("não confunde o (5 12) com data; data impossível ou ausente → null", () => {
    expect(horarioNoNomeArquivo("Amanda Ribeiro (5 12) ✅ - Recording")).toBeNull();
    expect(horarioNoNomeArquivo("Ana - 2026 02 31 11 49 GMT-03 00")).toBeNull();
    expect(horarioNoNomeArquivo("Ana - 2026 12 15 25 49")).toBeNull();
  });
});

describe("janelaGravacao", () => {
  it("sem horário no nome: 3h antes a 30 min depois de dataHoraGravacao", () => {
    const j = janelaGravacao(new Date("2026-12-15T18:00:00Z"), "Ana Souza (7/12) - Recording");
    expect(j).toEqual({ inicio: new Date("2026-12-15T15:00:00Z"), fim: new Date("2026-12-15T18:30:00Z"), origem: "dataHoraGravacao" });
  });
  it("com horário no nome: 90 min antes a 30 min depois dele (ignora dataHoraGravacao)", () => {
    const j = janelaGravacao(new Date("2026-12-15T20:00:00Z"), GRAVACAO_REAL);
    expect(j).toEqual({ inicio: new Date("2026-12-15T13:19:00Z"), fim: new Date("2026-12-15T15:19:00Z"), origem: "nome_arquivo" });
  });
});

describe("conferência pelo nome do arquivo", () => {
  it("lê o (N/T) do título", () => {
    expect(numeroNoNomeArquivo("Ana Souza (7/12) ✅ - 2026/12/15 14:00 GMT-03:00 - Recording")).toEqual({ numero: 7, total: 12 });
    expect(numeroNoNomeArquivo("Ana Souza (7_12) (2026-12-15 14:00 GMT-3)")).toEqual({ numero: 7, total: 12 });
    expect(numeroNoNomeArquivo("Ana Souza - Avaliação - 2026/12/15 14:00")).toBeNull();
    expect(numeroNoNomeArquivo(GRAVACAO_REAL)).toEqual({ numero: 5, total: 12 });
    expect(numeroNoNomeArquivo("Ana Souza - Avaliação - 2026 12 15 14 00 GMT-03 00")).toBeNull();
  });

  it("confere primeiro nome (sem acento/caixa) e número, ignorando os finais do título", () => {
    const s = sessao();
    expect(nomeArquivoConfereComSessao("Ana Souza (7/12) ✅ — Realizada (2026-12-15 14:00 GMT-3)", s)).toBe(true);
    expect(nomeArquivoConfereComSessao("ANA SOUZA (7/12) — Não realizada - Transcript", s)).toBe(true);
    expect(nomeArquivoConfereComSessao("Ana Souza (8/12) - Recording", s)).toBe(false);
    const amanda = sessao({ numeroSessao: 5, paciente: { nome: "Amanda Ribeiro", telefone: null } });
    expect(nomeArquivoConfereComSessao(GRAVACAO_REAL, amanda)).toBe(true);
    expect(nomeArquivoConfereComSessao(ANOTACOES_REAL, amanda)).toBe(true);
    expect(nomeArquivoConfereComSessao(GRAVACAO_REAL, { ...amanda, numeroSessao: 6 })).toBe(false);
    expect(nomeArquivoConfereComSessao("Mariana Lima (7/12) - Recording", s)).toBe(false); // "ana" só dentro de outra palavra
    expect(nomeArquivoConfereComSessao("Débora Silva - Avaliação", sessao({ paciente: { nome: "Debora Silva", telefone: null } }))).toBe(true);
  });

  it("escolhe a única sessão que confere; zero ou várias → motivo", () => {
    const a = sessao({ id: "a", numeroSessao: 7 });
    const b = sessao({ id: "b", numeroSessao: 8, inicio: new Date("2026-12-15T18:00:00Z") });
    expect(escolherSessaoGravada([a, b], "Ana Souza (8/12) - Recording")).toEqual({ sessao: b });
    expect(escolherSessaoGravada([], "Ana Souza (8/12)")).toEqual({ motivo: "nenhuma_sessao", quantidade: 0 });
    expect(escolherSessaoGravada([a], "Beatriz (7/12)")).toEqual({ motivo: "nome_nao_confere", quantidade: 1 });
    expect(escolherSessaoGravada([a, b], "Ana Souza - Recording")).toEqual({ motivo: "mais_de_uma_sessao", quantidade: 2 });
  });
});

describe("rotuloSessaoGravada ({{2}}, igual ao card)", () => {
  it("pacote → N/T", () => {
    expect(rotuloSessaoGravada(sessao())).toBe("7/12");
  });
  it("atendimento único → 'de {tipo}'", () => {
    expect(rotuloSessaoGravada(sessao({ tipoSessao: { nome: "Avaliação", ehAtendimentoUnico: true } }))).toBe("de Avaliação");
  });
  it("sem pacote → 'de {tipo}'; sem nada → null", () => {
    expect(rotuloSessaoGravada(sessao({ numeroSessao: null, totalPacote: null }))).toBe("de Online");
    expect(rotuloSessaoGravada(sessao({ numeroSessao: null, totalPacote: null, tipoSessao: null }))).toBeNull();
  });
});

describe("planejarAvisoGravacao", () => {
  it("parâmetros do modelo, botão com o id da pasta e texto do histórico", () => {
    const plano = planejarAvisoGravacao(sessao(), PASTA)!;
    expect(plano.nomeTemplate).toBe("aviso_gravacao_disponivel");
    expect(plano.parametros).toEqual(["Ana", "7/12", "15/12"]);
    expect(plano.sufixoBotaoUrl).toBe(PASTA);
    expect(plano.texto).toBe(
      // Igual ao corpo enviado à Meta (em análise), inclusive o espaço antes da quebra.
      "Olá, Ana! 😊\n\nA gravação da sua sessão 7/12, do dia 15/12, já está disponível na sua pasta.\n" +
        "É só clicar no botão abaixo para acessar. \n👇🏻👇🏻👇🏻\n" +
        `[botão Acessar minha pasta: https://drive.google.com/drive/folders/${PASTA}]`
    );
  });
  it("data no fuso de SP (sessão às 22h de 15/12 em SP = 01h UTC de 16/12)", () => {
    expect(planejarAvisoGravacao(sessao({ inicio: new Date("2026-12-16T01:00:00Z") }), PASTA)!.parametros[2]).toBe("15/12");
  });
  it("sem rótulo ou pasta inválida → null", () => {
    expect(planejarAvisoGravacao(sessao({ numeroSessao: null, totalPacote: null, tipoSessao: null }), PASTA)).toBeNull();
    expect(planejarAvisoGravacao(sessao(), "x/y")).toBeNull();
  });
});

describe("regra das 24h", () => {
  it("o aviso de gravação é saída automática: não conta como equipe escreveu", () => {
    expect(TIPOS_SAIDA_AUTOMATICA.has("aviso_gravacao")).toBe(true);
    const agora = new Date("2026-12-15T20:00:00Z");
    expect(
      houveMensagemHumanaRecente([{ direcao: "saida", respondidaPorIa: false, criadoEm: agora, tipo: "aviso_gravacao" }], agora)
    ).toBe(false);
  });
});
