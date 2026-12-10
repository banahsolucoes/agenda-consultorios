import { describe, expect, it } from "vitest";
import { camposAoMudarInicio, inicioMudou } from "./agendamentoInicio";

describe("camposAoMudarInicio", () => {
  const antigo = new Date("2026-11-28T17:00:00.000Z");

  it("início mudou → zera confirmação, confirmação do dia, aviso de 30 min, link do Meet automático e sessão começando", () => {
    expect(camposAoMudarInicio(antigo, new Date("2026-11-28T18:00:00.000Z"))).toEqual({
      confirmada: false,
      confirmacaoDiaEnviadaEm: null,
      confirmacaoDiaRespostaEm: null,
      confirmacaoDiaResposta: null,
      lembrete30EnviadoEm: null,
      linkMeetEnvioPrevistoEm: null,
      linkMeetEnviadoEm: null,
      sessaoComecandoEnviadoEm: null,
    });
  });

  it("mesmo instante (outro objeto Date) → nada", () => {
    expect(camposAoMudarInicio(antigo, new Date(antigo.getTime()))).toEqual({});
    expect(inicioMudou(antigo, new Date(antigo.getTime()))).toBe(false);
  });

  it("diferença de 1 minuto conta como mudança", () => {
    expect(inicioMudou(antigo, new Date(antigo.getTime() + 60_000))).toBe(true);
  });
});
