import { describe, expect, it } from "vitest";
import {
  MOTIVO_JANELA_FECHADA_MODELO_INATIVO,
  MOTIVO_JA_RECEBEU,
  MOTIVO_LINK_FORA_DO_PADRAO,
  conversaJanelaAberta,
  modeloLinkSessaoDiaAtivo,
  modeloLinkSessaoDiaV2Ativo,
  motivoPularLinksDia,
  parametrosModeloLinkSessaoDia,
  planejarEnvioLinksDia,
  rotuloSessaoModelo,
  textoModeloLinkSessaoDia,
  type SessaoLinksDia,
} from "./linksDia";

const sp = (iso: string) => new Date(`${iso}-03:00`);
const agora = sp("2099-12-02T07:00:00");
const inicio = sp("2099-12-02T14:30:00");

function sessao(m: Partial<SessaoLinksDia> = {}): SessaoLinksDia {
  return {
    status: "AGENDADA",
    arquivada: false,
    confirmada: true,
    inicio,
    pacienteId: "p1",
    telefonePaciente: "(11) 98765-4321",
    linkMeet: "https://meet.google.com/abc-defg-hij",
    linkMeetEnviadoEm: null,
    tipoSessao: { ehOnline: true },
    tipoSessaoPaciente: null,
    ...m,
  };
}

describe("modeloLinkSessaoDiaAtivo", () => {
  it("só 'true' liga", () => {
    expect(modeloLinkSessaoDiaAtivo({ WHATSAPP_LINK_MEET_MODELO_ATIVO: "true" })).toBe(true);
    expect(modeloLinkSessaoDiaAtivo({ WHATSAPP_LINK_MEET_MODELO_ATIVO: "1" })).toBe(false);
    expect(modeloLinkSessaoDiaAtivo({})).toBe(false);
  });
});

describe("motivoPularLinksDia", () => {
  it("online, confirmada, com link e telefone, futura e sem envio → recebe", () => {
    expect(motivoPularLinksDia(sessao(), agora)).toBeNull();
  });

  it.each<[string, Partial<SessaoLinksDia>, string]>([
    ["mentoria", { pacienteId: null }, "mentoria (sem paciente)"],
    ["cancelada", { status: "CANCELADA" }, "cancelada"],
    ["reagendada", { status: "REAGENDADA" }, "status REAGENDADA"],
    ["arquivada", { arquivada: true }, "arquivada"],
    ["já recebeu (inclusive pelo envio das 8h)", { linkMeetEnviadoEm: sp("2099-12-02T08:00:00") }, MOTIVO_JA_RECEBEU],
    ["presencial", { tipoSessao: { ehOnline: false } }, "presencial"],
    ["sem tipo nenhum", { tipoSessao: null, tipoSessaoPaciente: null }, "modalidade indefinida (sem tipo de sessão)"],
    ["sem link", { linkMeet: null }, "sem link do Meet"],
    ["link em branco", { linkMeet: "  " }, "sem link do Meet"],
    ["não confirmada", { confirmada: false }, "não confirmada"],
    ["já começou", { inicio: sp("2099-12-02T06:59:00") }, "a sessão já começou"],
    ["começa agora", { inicio: agora }, "a sessão já começou"],
    ["sem telefone", { telefonePaciente: null }, "sem telefone"],
    ["telefone inválido", { telefonePaciente: "123" }, "telefone inválido"],
  ])("%s", (_, m, motivo) => {
    expect(motivoPularLinksDia(sessao(m), agora)).toBe(motivo);
  });

  it("sem tipo no agendamento usa o do paciente (mesma regra do aviso de 30 min)", () => {
    expect(motivoPularLinksDia(sessao({ tipoSessao: null, tipoSessaoPaciente: { ehOnline: true } }), agora)).toBeNull();
    expect(motivoPularLinksDia(sessao({ tipoSessao: null, tipoSessaoPaciente: { ehOnline: false } }), agora)).toBe("presencial");
  });

  it("presencial sem link: o motivo é presencial", () => {
    expect(motivoPularLinksDia(sessao({ tipoSessao: { ehOnline: false }, linkMeet: null }), agora)).toBe("presencial");
  });
});

describe("parâmetros do modelo link_sessao_dia", () => {
  it("{{1}} primeiro nome, {{2}} dd/mm, {{3}} HH:mm em SP, {{4}} numero/total", () => {
    expect(
      parametrosModeloLinkSessaoDia({ primeiroNome: "Ana", inicio, numeroSessao: 3, totalPacote: 4, ehAtendimentoUnico: false })
    ).toEqual(["Ana", "02/12", "14:30", "3/4"]);
  });

  it("horário em SP mesmo com a virada do dia em UTC", () => {
    const noite = sp("2099-12-02T22:15:00"); // 01:15 UTC do dia 03
    expect(
      parametrosModeloLinkSessaoDia({ primeiroNome: "Ana", inicio: noite, numeroSessao: 1, totalPacote: 4, ehAtendimentoUnico: false })
    ).toEqual(["Ana", "02/12", "22:15", "1/4"]);
  });

  it("{{4}}: avaliação, sem pacote", () => {
    expect(rotuloSessaoModelo({ numeroSessao: 1, totalPacote: 1, ehAtendimentoUnico: true })).toBe("de avaliação");
    expect(rotuloSessaoModelo({ numeroSessao: null, totalPacote: 4, ehAtendimentoUnico: false })).toBe("confirmada");
    expect(rotuloSessaoModelo({ numeroSessao: 2, totalPacote: null, ehAtendimentoUnico: false })).toBe("confirmada");
  });

  it("texto do histórico = corpo exato preenchido + destino do botão", () => {
    expect(textoModeloLinkSessaoDia(["Ana", "02/12", "14:30", "3/4"], "https://meet.google.com/abc-defg-hij")).toBe(
      "Olá, Ana!!! 💜\nEsse será o link para a sua sessão no dia *02/12*, às *14:30*.\n🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.\nSessão 3/4\nQualquer coisa, estamos por aqui.\n\nDai 🥰\n\n[Botão: https://meet.google.com/abc-defg-hij]"
    );
  });
});

describe("planejarEnvioLinksDia", () => {
  const templateMeet = "Olá {nome}!!!\nDia {data}, às {hora}hr.\n🔗 {link} 🔗\nSessão {numero}/{total}\nDai";
  const dados = {
    nomePaciente: "Ana Souza",
    primeiroNome: "Ana",
    inicio,
    linkMeet: "https://meet.google.com/abc-defg-hij",
    numeroSessao: 3,
    totalPacote: 4,
    ehAtendimentoUnico: false,
  };
  const aberta = sp("2099-12-02T20:00:00");

  it("janela aberta → texto livre com o templateMeet (mesmo texto do envio automático)", () => {
    expect(planejarEnvioLinksDia({ janelaAbertaAte: aberta, agora, modeloAtivo: false, templateMeet, dados })).toEqual({
      via: "livre",
      texto: "Olá Ana!!!\nDia 02/12, às 14:30hr.\n🔗 https://meet.google.com/abc-defg-hij 🔗\nSessão 3/4\nDai",
    });
  });

  it("janela aberta e link fora do padrão → texto livre mesmo assim", () => {
    const r = planejarEnvioLinksDia({ janelaAbertaAte: aberta, agora, modeloAtivo: true, templateMeet, dados: { ...dados, linkMeet: "https://zoom.us/j/1" } });
    expect(r.via).toBe("livre");
  });

  it("janela fechada + modelo ligado → modelo com o código do Meet no botão", () => {
    expect(planejarEnvioLinksDia({ janelaAbertaAte: null, agora, modeloAtivo: true, templateMeet, dados })).toEqual({
      via: "modelo",
      template: "link_sessao_dia",
      parametros: ["Ana", "02/12", "14:30", "3/4"],
      sufixoBotaoUrl: "abc-defg-hij",
      texto: expect.stringContaining("Sessão 3/4"),
    });
  });

  it("janela vencida conta como fechada", () => {
    const r = planejarEnvioLinksDia({ janelaAbertaAte: agora, agora, modeloAtivo: true, templateMeet, dados });
    expect(r.via).toBe("modelo");
  });

  it("janela fechada + modelo desligado → pula (aguardando aprovação)", () => {
    expect(planejarEnvioLinksDia({ janelaAbertaAte: null, agora, modeloAtivo: false, templateMeet, dados })).toEqual({
      via: "pular",
      motivo: MOTIVO_JANELA_FECHADA_MODELO_INATIVO,
    });
  });

  it("janela fechada + link fora do padrão do Meet → pula com motivo", () => {
    for (const linkMeet of ["https://zoom.us/j/1", "https://meet.google.com/", "meet.google.com/abc"]) {
      expect(planejarEnvioLinksDia({ janelaAbertaAte: null, agora, modeloAtivo: true, templateMeet, dados: { ...dados, linkMeet } })).toEqual({
        via: "pular",
        motivo: MOTIVO_LINK_FORA_DO_PADRAO,
      });
    }
  });

  it("código sem query string", () => {
    const r = planejarEnvioLinksDia({
      janelaAbertaAte: null,
      agora,
      modeloAtivo: true,
      templateMeet,
      dados: { ...dados, linkMeet: "https://meet.google.com/abc-defg-hij?authuser=0" },
    });
    expect(r.via === "modelo" && r.sufixoBotaoUrl).toBe("abc-defg-hij");
  });
});

describe("conversaJanelaAberta", () => {
  it("casa pela chave do Funil (ignora o 9º dígito) e pega a janela mais longa", () => {
    const conversas = [
      { id: "a", telefone: "551187654321", janelaAbertaAte: sp("2099-12-02T10:00:00") }, // sem o 9
      { id: "b", telefone: "5511987654321", janelaAbertaAte: sp("2099-12-02T12:00:00") },
      { id: "c", telefone: "5511911112222", janelaAbertaAte: sp("2099-12-02T23:00:00") }, // outro número
    ];
    expect(conversaJanelaAberta("(11) 98765-4321", conversas, agora)?.id).toBe("b");
    expect(conversaJanelaAberta("(11) 98765-4321", conversas.slice(0, 1), agora)?.id).toBe("a");
  });

  it("janela vencida ou sem janela → null", () => {
    const conversas = [
      { id: "a", telefone: "5511987654321", janelaAbertaAte: sp("2099-12-02T06:00:00") },
      { id: "b", telefone: "5511987654321", janelaAbertaAte: null },
    ];
    expect(conversaJanelaAberta("5511987654321", conversas, agora)).toBeNull();
  });
});

describe("link_sessao_dia_v2", () => {
  const agora2 = new Date("2026-12-02T12:00:00Z");
  const dados2 = {
    nomePaciente: "Ana Souza",
    primeiroNome: "Ana",
    inicio: new Date("2026-12-02T17:30:00Z"),
    linkMeet: "https://meet.google.com/abc-defg-hij",
    numeroSessao: 3,
    totalPacote: 4,
    ehAtendimentoUnico: false,
  };

  it("flag desligada por padrão; ligada → modelo _v2 com a linha do botão no fim e sem a frase do meio", () => {
    expect(modeloLinkSessaoDiaV2Ativo({})).toBe(false);
    expect(modeloLinkSessaoDiaV2Ativo({ WHATSAPP_LINK_SESSAO_DIA_V2_ATIVO: "true" })).toBe(true);
    const r = planejarEnvioLinksDia({ janelaAbertaAte: null, agora: agora2, modeloAtivo: true, modeloV2Ativo: true, templateMeet: "", dados: dados2 });
    expect(r).toEqual({
      via: "modelo",
      template: "link_sessao_dia_v2",
      parametros: ["Ana", "02/12", "14:30", "3/4"],
      sufixoBotaoUrl: "abc-defg-hij",
      texto:
        "Olá, Ana!!! 💜\nEsse será o link para a sua sessão no dia *02/12*, às *14:30*.\nSessão 3/4\nQualquer coisa, estamos por aqui.\n\nDai 🥰\n\n👇 Toque no botão abaixo para acessar.\n\n[Botão: https://meet.google.com/abc-defg-hij]",
    });
  });
});
