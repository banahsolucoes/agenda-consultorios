import { describe, expect, it } from "vitest";
import {
  avaliarDesfazerFerias,
  deslocarSemanasSP,
  domingoDePascoa,
  encontrarSobreposicoes,
  feriadosNacionais,
  formatarSessaoFerias,
  lerParametrosFerias,
  montarPreviaFerias,
  motivoDiaSemAtendimento,
  type SessaoFerias,
} from "./feriasColetivas";
import { componentesSP } from "./timezone";

const AGORA = new Date("2026-11-30T15:00:00Z"); // 30/11/2026 12:00 SP

function sessao(p: Omit<Partial<SessaoFerias>, "inicio"> & { id: string; inicio: string }): SessaoFerias {
  return {
    duracaoMin: 45,
    status: "AGENDADA",
    confirmada: false,
    pacienteId: "pac-1",
    alunoId: null,
    nome: "Ana",
    pacoteId: "pct-1",
    limiteCadencia: 1,
    numeroSessao: 1,
    ...p,
    inicio: new Date(p.inicio),
  };
}

describe("deslocarSemanasSP — mesmo dia da semana e horário em SP", () => {
  it("caso real: seg 21/12/2026 14:00 + 3 semanas = seg 11/01/2027 14:00 (virada de ano)", () => {
    const nova = deslocarSemanasSP(new Date("2026-12-21T17:00:00Z"), 3);
    expect(nova.toISOString()).toBe("2027-01-11T17:00:00.000Z");
    const c = componentesSP(nova);
    expect([c.ano, c.mes, c.dia, c.hora, c.minuto, c.diaSemana]).toEqual([2027, 1, 11, 14, 0, 1]);
  });

  it("23:30 de SP (já é o dia seguinte em UTC) continua 23:30 do mesmo dia da semana", () => {
    // qui 31/12/2026 23:30 SP = sex 01/01/2027 02:30 UTC
    const nova = deslocarSemanasSP(new Date("2027-01-01T02:30:00Z"), 1);
    const c = componentesSP(nova);
    expect([c.ano, c.mes, c.dia, c.hora, c.minuto, c.diaSemana]).toEqual([2027, 1, 7, 23, 30, 4]);
    expect(nova.toISOString()).toBe("2027-01-08T02:30:00.000Z");
  });

  it("atravessando o INÍCIO do horário de verão (04/11/2018) mantém 14:00 de parede", () => {
    // seg 29/10/2018 14:00 BRT (-03) → seg 05/11/2018 14:00 BRST (-02)
    const nova = deslocarSemanasSP(new Date("2018-10-29T17:00:00Z"), 1);
    expect(nova.toISOString()).toBe("2018-11-05T16:00:00.000Z");
    expect(componentesSP(nova).hora).toBe(14);
  });

  it("atravessando o FIM do horário de verão (17/02/2019) mantém 14:00 de parede", () => {
    const nova = deslocarSemanasSP(new Date("2019-02-11T16:00:00Z"), 1);
    expect(nova.toISOString()).toBe("2019-02-18T17:00:00.000Z");
    expect(componentesSP(nova).hora).toBe(14);
  });

  it("12 semanas atravessando fim de mês e de ano", () => {
    const nova = deslocarSemanasSP(new Date("2026-12-04T13:00:00Z"), 12); // sex 04/12 10:00
    const c = componentesSP(nova);
    expect([c.ano, c.mes, c.dia, c.hora, c.diaSemana]).toEqual([2027, 2, 26, 10, 5]);
  });
});

describe("formatarSessaoFerias", () => {
  it('"21/12 seg 14:00"', () => {
    expect(formatarSessaoFerias(new Date("2026-12-21T17:00:00Z"))).toBe("21/12 seg 14:00");
    expect(formatarSessaoFerias(new Date("2027-01-11T17:00:00Z"))).toBe("11/01 seg 14:00");
  });
});

describe("lerParametrosFerias", () => {
  it("caso real: 18/12/2026 vira 00:00 de SP (03:00 UTC)", () => {
    const r = lerParametrosFerias({ aPartirDe: "2026-12-18", semanas: "3" }, AGORA);
    expect(r).toEqual({
      ok: true,
      params: { aPartirDeISO: "2026-12-18", aPartirDe: new Date("2026-12-18T03:00:00Z"), semanas: 3, incluirMentoria: false },
    });
  });

  it("hoje é aceito; ontem não", () => {
    expect(lerParametrosFerias({ aPartirDe: "2026-11-30", semanas: 1 }, AGORA).ok).toBe(true);
    const r = lerParametrosFerias({ aPartirDe: "2026-11-29", semanas: 1 }, AGORA);
    expect(r).toEqual({ ok: false, erro: expect.stringContaining("antes de hoje") });
  });

  it("hoje em SP mesmo quando em UTC já é amanhã (23h de SP)", () => {
    const agora = new Date("2026-12-01T02:00:00Z"); // 30/11 23:00 SP
    expect(lerParametrosFerias({ aPartirDe: "2026-11-30", semanas: 1 }, agora).ok).toBe(true);
  });

  it.each([0, 13, 2.5, "", "abc", null])("semanas inválidas: %s", (semanas) => {
    expect(lerParametrosFerias({ aPartirDe: "2026-12-18", semanas }, AGORA).ok).toBe(false);
  });

  it("data inválida ou ausente", () => {
    expect(lerParametrosFerias({ aPartirDe: "2026-02-30", semanas: 1 }, AGORA).ok).toBe(false);
    expect(lerParametrosFerias({ aPartirDe: "18/12/2026", semanas: 1 }, AGORA).ok).toBe(false);
    expect(lerParametrosFerias({ semanas: 1 }, AGORA).ok).toBe(false);
  });

  it("mentoria: true, \"true\" e \"1\" ligam; o resto desliga", () => {
    for (const v of [true, "true", "1"]) {
      const r = lerParametrosFerias({ aPartirDe: "2026-12-18", semanas: 3, incluirMentoria: v }, AGORA);
      expect(r.ok && r.params.incluirMentoria).toBe(true);
    }
    for (const v of [false, "0", undefined, "sim"]) {
      const r = lerParametrosFerias({ aPartirDe: "2026-12-18", semanas: 3, incluirMentoria: v }, AGORA);
      expect(r.ok && r.params.incluirMentoria).toBe(false);
    }
  });
});

describe("feriados nacionais", () => {
  it("Páscoa", () => {
    expect(domingoDePascoa(2024)).toEqual({ mes: 3, dia: 31 });
    expect(domingoDePascoa(2026)).toEqual({ mes: 4, dia: 5 });
    expect(domingoDePascoa(2027)).toEqual({ mes: 3, dia: 28 });
  });

  it("2027: fixos + Carnaval, Sexta-feira Santa e Corpus Christi", () => {
    const f = feriadosNacionais(2027);
    expect(f.get("01-01")).toBe("Confraternização Universal");
    expect(f.get("11-20")).toBe("Consciência Negra");
    expect(f.get("02-08")).toBe("Carnaval");
    expect(f.get("02-09")).toBe("Carnaval");
    expect(f.get("03-26")).toBe("Sexta-feira Santa");
    expect(f.get("05-27")).toBe("Corpus Christi");
  });
});

describe("motivoDiaSemAtendimento — só sábado, domingo e feriado", () => {
  it("sexta 10:00 e segunda 18:00 NÃO avisam (atendimento regular)", () => {
    expect(motivoDiaSemAtendimento(new Date("2027-01-15T13:00:00Z"))).toBeNull(); // sex 15/01 10:00
    expect(motivoDiaSemAtendimento(new Date("2027-01-11T21:00:00Z"))).toBeNull(); // seg 11/01 18:00
    expect(motivoDiaSemAtendimento(new Date("2027-01-11T23:30:00Z"))).toBeNull(); // seg 20:30
  });

  it("sábado e domingo (no fuso de SP)", () => {
    expect(motivoDiaSemAtendimento(new Date("2027-01-16T13:00:00Z"))).toBe("sábado");
    expect(motivoDiaSemAtendimento(new Date("2027-01-17T13:00:00Z"))).toBe("domingo");
    // sex 15/01 23:00 SP = sáb 02:00 UTC → ainda sexta em SP
    expect(motivoDiaSemAtendimento(new Date("2027-01-16T02:00:00Z"))).toBeNull();
  });

  it("feriado nacional (fixo e móvel)", () => {
    expect(motivoDiaSemAtendimento(new Date("2027-04-21T17:00:00Z"))).toBe("feriado (Tiradentes)");
    expect(motivoDiaSemAtendimento(new Date("2027-03-26T13:00:00Z"))).toBe("feriado (Sexta-feira Santa)");
    expect(motivoDiaSemAtendimento(new Date("2027-01-01T13:00:00Z"))).toBe("feriado (Confraternização Universal)");
  });

  it("sábado que é feriado lista os dois", () => {
    expect(motivoDiaSemAtendimento(new Date("2027-12-25T13:00:00Z"))).toBe("sábado, feriado (Natal)");
  });
});

describe("encontrarSobreposicoes", () => {
  const m = (id: string, inicio: string, nome = id) => ({ id, nome, inicio: new Date(inicio), duracaoMin: 45 });

  it("movida × fixa no mesmo horário (e encostadas não contam)", () => {
    const pares = encontrarSobreposicoes(
      [m("a", "2027-01-11T17:00:00Z")],
      [m("x", "2027-01-11T17:30:00Z"), m("y", "2027-01-11T17:45:00Z")]
    );
    expect(pares.map(({ a, b }) => [a.id, b.id])).toEqual([["a", "x"]]);
  });

  it("duas fixas entre si não são assunto das férias", () => {
    expect(encontrarSobreposicoes([], [m("x", "2027-01-11T17:00:00Z"), m("y", "2027-01-11T17:00:00Z")])).toEqual([]);
  });

  it("sessão que também está na lista de fixas (a própria movida) é ignorada", () => {
    expect(encontrarSobreposicoes([m("a", "2027-01-11T17:00:00Z")], [m("a", "2027-01-11T17:00:00Z")])).toEqual([]);
  });
});

describe("montarPreviaFerias", () => {
  it("totais, linhas por paciente, perde o ✅, validade e movimentos", () => {
    const previa = montarPreviaFerias({
      semanas: 3,
      sessoes: [
        sessao({ id: "s1", inicio: "2026-12-21T17:00:00Z", confirmada: true }),
        sessao({ id: "s2", inicio: "2026-12-28T17:00:00Z", numeroSessao: 2, status: "REAGENDADA" }),
        sessao({ id: "s3", inicio: "2026-12-22T13:00:00Z", pacienteId: "pac-2", nome: "Bruno", pacoteId: "pct-2" }),
        sessao({ id: "m1", inicio: "2026-12-23T13:00:00Z", pacienteId: null, alunoId: "al-1", nome: "Mentorada", pacoteId: null }),
      ],
      fixasAgenda: [],
      fixasPorPaciente: new Map(),
    });
    expect(previa.totalSessoes).toBe(4);
    expect(previa.totalPacientes).toBe(2);
    expect(previa.totalMentorados).toBe(1);
    expect(previa.totalPacotes).toBe(2);
    expect(previa.confirmadasPerdem).toBe(1);
    expect(previa.diasExtraValidade).toBe(21);
    const ana = previa.pessoas.find((p) => p.nome === "Ana")!;
    expect(ana.linhas.map((l) => `${l.de} → ${l.para}`)).toEqual(["21/12 seg 14:00 → 11/01 seg 14:00", "28/12 seg 14:00 → 18/01 seg 14:00"]);
    expect(ana.linhas[1].status).toBe("REAGENDADA");
    expect(previa.pessoas.find((p) => p.nome === "Mentorada")!.tipo).toBe("MENTORADO");
    expect(previa.movimentos.find((x) => x.agendamentoId === "s1")!.inicioDepois.toISOString()).toBe("2027-01-11T17:00:00.000Z");
    expect(previa.avisos).toEqual({ sobreposicao: [], diaSemAtendimento: [], cadencia: [] });
  });

  it("avisos: sobreposição com sessão que fica, sábado/feriado e cadência", () => {
    const previa = montarPreviaFerias({
      semanas: 1,
      sessoes: [
        sessao({ id: "s1", inicio: "2027-01-04T17:00:00Z" }), // seg 04/01 → seg 11/01 14:00
        sessao({ id: "s2", inicio: "2027-01-09T13:00:00Z", pacienteId: "pac-2", nome: "Bruno", pacoteId: "pct-2" }), // sáb
        sessao({ id: "s3", inicio: "2027-04-14T17:00:00Z", pacienteId: "pac-3", nome: "Caio", pacoteId: "pct-3" }), // → 21/04 Tiradentes
      ],
      fixasAgenda: [{ id: "f1", inicio: new Date("2027-01-11T17:15:00Z"), duracaoMin: 45, nome: "Davi" }],
      // Ana já tem outra sessão (que não se move) na semana de 11/01.
      fixasPorPaciente: new Map([["pac-1", [{ id: "x", inicio: new Date("2027-01-13T17:00:00Z"), status: "AGENDADA" }]]]),
    });
    expect(previa.avisos.sobreposicao).toEqual(["11/01 seg 14:15: Davi coincide com Ana (14:00)"]);
    expect(previa.avisos.diaSemAtendimento).toEqual([
      "Bruno — 16/01 sáb 10:00: sábado",
      "Caio — 21/04 qua 14:00: feriado (Tiradentes)",
    ]);
    expect(previa.avisos.cadencia).toHaveLength(1);
    expect(previa.avisos.cadencia[0]).toContain("Ana");
    const linhaAna = previa.pessoas.find((p) => p.nome === "Ana")!.linhas[0];
    expect(linhaAna.avisos).toEqual(["mesmo horário de Davi", expect.stringContaining("cadência")]);
  });

  it("deslocamento uniforme preserva a cadência (sem aviso entre as próprias movidas)", () => {
    const previa = montarPreviaFerias({
      semanas: 3,
      sessoes: [1, 2, 3, 4].map((n) =>
        sessao({ id: `s${n}`, inicio: new Date(Date.UTC(2026, 11, 14 + 7 * n, 17)).toISOString(), numeroSessao: n })
      ),
      fixasAgenda: [],
      fixasPorPaciente: new Map([["pac-1", [{ id: "p", inicio: new Date("2026-12-14T17:00:00Z"), status: "REALIZADA" }]]]),
    });
    expect(previa.avisos.cadencia).toEqual([]);
  });
});

describe("avaliarDesfazerFerias", () => {
  const item = (id: string, atual: { inicio: string; status?: string; arquivada?: boolean } | null) => ({
    agendamentoId: id,
    nome: `Paciente ${id}`,
    inicioAntes: new Date("2026-12-21T17:00:00Z"),
    inicioDepois: new Date("2027-01-11T17:00:00Z"),
    atual: atual && { inicio: new Date(atual.inicio), status: atual.status ?? "AGENDADA", arquivada: atual.arquivada ?? false },
  });

  it("intactas voltam; realizada/cancelada/arquivada/excluída ficam", () => {
    const r = avaliarDesfazerFerias(
      [
        item("a", { inicio: "2027-01-11T17:00:00Z" }),
        item("b", { inicio: "2027-01-11T17:00:00Z", status: "REAGENDADA" }),
        item("c", { inicio: "2027-01-11T17:00:00Z", status: "CANCELADA" }),
        item("d", { inicio: "2027-01-11T17:00:00Z", arquivada: true }),
        item("e", null),
      ],
      AGORA
    );
    expect(r.voltam.map((v) => v.agendamentoId)).toEqual(["a", "b"]);
    expect(r.ficam.map((f) => [f.agendamentoId, f.motivo])).toEqual([
      ["c", "status cancelada"],
      ["d", "arquivada"],
      ["e", "sessão excluída"],
    ]);
    expect(r.bloqueios).toEqual([]);
  });

  it("sessão movida à mão depois das férias bloqueia", () => {
    const r = avaliarDesfazerFerias([item("a", { inicio: "2027-01-12T17:00:00Z" })], AGORA);
    expect(r.bloqueios).toEqual(["Paciente a: sessão de 11/01 seg 14:00 foi movida depois das férias (está em 12/01 ter 14:00)"]);
    expect(r.voltam).toEqual([]);
  });

  it("data original que já passou bloqueia", () => {
    const r = avaliarDesfazerFerias([item("a", { inicio: "2027-01-11T17:00:00Z" })], new Date("2026-12-22T12:00:00Z"));
    expect(r.bloqueios).toEqual(["Paciente a: a data original 21/12 seg 14:00 já passou"]);
  });
});
