import { describe, expect, it } from "vitest";
import { textoSemanaDestino } from "@/lib/empurrarPreview";

const SEG_21_12_2026 = { ano: 2026, mes: 12, dia: 21 };

describe("textoSemanaDestino (modal Empurrar sessões)", () => {
  it("0 semanas: semana atual", () => {
    expect(textoSemanaDestino(SEG_21_12_2026, 0)).toBe("semana atual · 21/12 a 25/12");
  });
  it("1 semana: segunda no mesmo ano, sexta no ano seguinte → sem ano", () => {
    expect(textoSemanaDestino(SEG_21_12_2026, 1)).toBe("28/12 a 01/01");
  });
  it("semana de destino em outro ano → ano no fim", () => {
    expect(textoSemanaDestino(SEG_21_12_2026, 2)).toBe("04/01 a 08/01/2027");
    expect(textoSemanaDestino(SEG_21_12_2026, 10)).toBe("01/03 a 05/03/2027");
  });
  it("atravessa o fim de mês e o horário de verão sem errar o dia", () => {
    expect(textoSemanaDestino({ ano: 2026, mes: 1, dia: 26 }, 1)).toBe("02/02 a 06/02");
    expect(textoSemanaDestino({ ano: 2026, mes: 10, dia: 26 }, 1)).toBe("02/11 a 06/11");
  });
});
