import { describe, expect, it } from "vitest";
import {
  calcularEnvioLinkMeet,
  janelaAberta,
  linkMeetAutoAtivo,
  montarTextoLinkMeetDia,
  motivoNaoEnviarLinkMeet,
  type SessaoLinkMeet,
} from "./linkMeetAuto";

// Horários em SP = UTC−3.
const sp = (iso: string) => new Date(`${iso}-03:00`);
const sessao15h = sp("2099-12-02T15:00:00"); // quarta 15h
const oitoHoras = sp("2099-12-02T08:00:00");

describe("trava", () => {
  it("só 'true' liga", () => {
    expect(linkMeetAutoAtivo({ WHATSAPP_LINK_MEET_AUTO_ATIVO: "true" })).toBe(true);
    expect(linkMeetAutoAtivo({})).toBe(false);
    expect(linkMeetAutoAtivo({ WHATSAPP_LINK_MEET_AUTO_ATIVO: "1" })).toBe(false);
  });
});

describe("calcularEnvioLinkMeet", () => {
  it("SIM na véspera à tarde (janela até a tarde do dia) → 08:00 do dia da sessão", () => {
    const agora = sp("2099-12-01T14:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-02T14:00:00") })).toEqual({
      quando: "agendado",
      em: oitoHoras,
      regra: "8h",
    });
  });

  it("SIM na véspera às 7h (janela fecha às 7h do dia) → janela − 1h (06:00)", () => {
    const agora = sp("2099-12-01T07:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-02T07:00:00") })).toEqual({
      quando: "agendado",
      em: sp("2099-12-02T06:00:00"),
      regra: "janela_menos_1h",
    });
  });

  it("janela fecha logo depois das 8h (dentro da margem do cron) → janela − 1h", () => {
    const agora = sp("2099-12-01T08:05:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-02T08:05:00") })).toEqual({
      quando: "agendado",
      em: sp("2099-12-02T07:05:00"),
      regra: "janela_menos_1h",
    });
  });

  it("janela fecha às 8h15 em ponto → ainda vale 08:00", () => {
    const agora = sp("2099-12-01T08:15:00");
    const plano = calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-02T08:15:00") });
    expect(plano).toMatchObject({ quando: "agendado", regra: "8h" });
  });

  it("SIM no próprio dia depois das 8h → logo após o SIM", () => {
    const agora = sp("2099-12-02T10:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-03T10:00:00") })).toEqual({
      quando: "agora",
    });
  });

  it("SIM no próprio dia antes das 8h → 08:00", () => {
    const agora = sp("2099-12-02T06:30:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-03T06:30:00") })).toMatchObject({
      regra: "8h",
    });
  });

  it("sessão antes das 8h: 08:00 passa do início; janela − 1h também → logo após o SIM", () => {
    const sessao7h = sp("2099-12-02T07:00:00");
    const agora = sp("2099-12-01T16:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao7h, janelaAbertaAte: sp("2099-12-02T16:00:00") })).toEqual({
      quando: "agora",
    });
  });

  it("sessão antes das 8h e janela − 1h antes do início → janela − 1h", () => {
    const sessao7h = sp("2099-12-02T07:00:00");
    const agora = sp("2099-12-01T05:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao7h, janelaAbertaAte: sp("2099-12-02T05:00:00") })).toEqual({
      quando: "agendado",
      em: sp("2099-12-02T04:00:00"),
      regra: "janela_menos_1h",
    });
  });

  it("janela fechando em menos de 1h → logo após o SIM", () => {
    const agora = sp("2099-12-02T09:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao15h, janelaAbertaAte: sp("2099-12-02T09:30:00") })).toEqual({
      quando: "agora",
    });
  });

  it("sem janela conhecida → logo após o SIM", () => {
    expect(calcularEnvioLinkMeet({ agora: sp("2099-12-01T14:00:00"), inicio: sessao15h, janelaAbertaAte: null })).toEqual({
      quando: "agora",
    });
  });

  it("08:00 é do dia da sessão no calendário de SP (sessão 22h30 SP = dia seguinte em UTC)", () => {
    const sessao2230 = sp("2099-12-02T22:30:00"); // 2099-12-03T01:30Z
    const agora = sp("2099-12-01T20:00:00");
    expect(calcularEnvioLinkMeet({ agora, inicio: sessao2230, janelaAbertaAte: sp("2099-12-02T20:00:00") })).toEqual({
      quando: "agendado",
      em: oitoHoras,
      regra: "8h",
    });
  });
});

describe("motivoNaoEnviarLinkMeet (reconferência)", () => {
  const agora = sp("2099-12-02T08:00:00");
  const base: SessaoLinkMeet = {
    status: "AGENDADA",
    arquivada: false,
    confirmada: true,
    inicio: sessao15h,
    linkMeet: "https://meet.google.com/abc",
    linkMeetEnvioPrevistoEm: oitoHoras,
    linkMeetEnviadoEm: null,
  };

  it("tudo certo → null", () => {
    expect(motivoNaoEnviarLinkMeet(base, agora)).toBeNull();
  });

  it("idempotência e mudanças na sessão", () => {
    expect(motivoNaoEnviarLinkMeet({ ...base, linkMeetEnviadoEm: oitoHoras }, agora)).toBe("já enviado");
    expect(motivoNaoEnviarLinkMeet({ ...base, linkMeetEnvioPrevistoEm: null }, agora)).toBe("sem envio previsto");
    expect(motivoNaoEnviarLinkMeet({ ...base, status: "CANCELADA" }, agora)).toMatch(/não está mais agendada/);
    expect(motivoNaoEnviarLinkMeet({ ...base, arquivada: true }, agora)).toMatch(/não está mais agendada/);
    expect(motivoNaoEnviarLinkMeet({ ...base, confirmada: false }, agora)).toBe("sessão não está mais confirmada");
    expect(motivoNaoEnviarLinkMeet({ ...base, linkMeet: null }, agora)).toBe("sessão sem link do Meet");
    expect(motivoNaoEnviarLinkMeet(base, sp("2099-12-02T15:00:00"))).toBe("a sessão já começou");
    expect(motivoNaoEnviarLinkMeet({ ...base, inicio: sp("2099-12-02T07:30:00") }, sp("2099-12-02T07:00:00"))).toBe(
      "o início da sessão mudou"
    );
  });

  it("janelaAberta", () => {
    expect(janelaAberta(sp("2099-12-02T08:01:00"), agora)).toBe(true);
    expect(janelaAberta(agora, agora)).toBe(false);
    expect(janelaAberta(null, agora)).toBe(false);
  });
});

describe("montarTextoLinkMeetDia", () => {
  const template = "Oi {nome}! Sessão {data} às {hora}\nSessão {numero}/{total}\n{link}";
  const s = {
    nomePaciente: "Ana Souza",
    inicio: sessao15h,
    linkMeet: "https://meet.google.com/abc",
    numeroSessao: 3,
    totalPacote: 4,
    ehAtendimentoUnico: false,
  };

  it("mesmas variáveis do cron antigo", () => {
    expect(montarTextoLinkMeetDia(template, s)).toBe("Oi Ana! Sessão 02/12 às 15:00\nSessão 3/4\nhttps://meet.google.com/abc");
  });

  it("sem pacote tira a linha do contador; atendimento único vira 'Avaliação'", () => {
    expect(montarTextoLinkMeetDia(template, { ...s, numeroSessao: null })).toBe(
      "Oi Ana! Sessão 02/12 às 15:00\nhttps://meet.google.com/abc"
    );
    expect(montarTextoLinkMeetDia(template, { ...s, ehAtendimentoUnico: true })).toBe(
      "Oi Ana! Sessão 02/12 às 15:00\nAvaliação\nhttps://meet.google.com/abc"
    );
  });
});
