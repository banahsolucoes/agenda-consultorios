import { describe, expect, it } from "vitest";
import { parseNumerosTeste } from "./canal";
import {
  LINK_ENDERECO_PRESENCIAL,
  destinatarioPermitidoLembrete30min,
  flagsLembrete30min,
  janelaDoTelefone,
  janelaLembrete30min,
  modalidadeSessao,
  motivoInelegivelLembrete30min,
  planejarEnvioLembrete30min,
  textoLembrete30min,
  type AgendamentoLembrete30min,
} from "./lembrete30min";

// 14:00 em São Paulo (UTC-3).
const agora = new Date("2026-11-26T17:00:00Z");
const minutos = (m: number) => new Date(agora.getTime() + m * 60 * 1000);

const elegivel: AgendamentoLembrete30min = {
  inicio: minutos(30),
  status: "AGENDADA",
  confirmada: true,
  arquivada: false,
  pacienteId: "pac1",
  lembrete30EnviadoEm: null,
  telefonePaciente: "(11) 99394-4786",
};

describe("janela de 20 a 35 minutos", () => {
  it("limites calculados a partir de agora", () => {
    const { inicio, fim } = janelaLembrete30min(agora);
    expect(inicio).toEqual(minutos(20));
    expect(fim).toEqual(minutos(35));
  });

  it("dentro da janela, inclusive nos limites", () => {
    for (const m of [20, 24, 25, 30, 35]) {
      expect(motivoInelegivelLembrete30min({ ...elegivel, inicio: minutos(m) }, agora)).toBeNull();
    }
  });

  it("fora da janela", () => {
    for (const m of [19, 19.99, 35.01, 36, 120, -5]) {
      expect(motivoInelegivelLembrete30min({ ...elegivel, inicio: minutos(m) }, agora)).toBe("fora_da_janela");
    }
  });
});

describe("filtro de confirmados", () => {
  it("só AGENDADA e confirmada", () => {
    expect(motivoInelegivelLembrete30min({ ...elegivel, confirmada: false }, agora)).toBe("nao_confirmada");
    for (const status of ["CANCELADA", "REAGENDADA", "REALIZADA", "NAO_REALIZADA"]) {
      expect(motivoInelegivelLembrete30min({ ...elegivel, status }, agora)).toBe("nao_agendada");
    }
  });

  it("arquivada, mentoria (sem paciente) e telefone inválido ficam de fora", () => {
    expect(motivoInelegivelLembrete30min({ ...elegivel, arquivada: true }, agora)).toBe("arquivada");
    expect(motivoInelegivelLembrete30min({ ...elegivel, pacienteId: null }, agora)).toBe("sem_paciente");
    expect(motivoInelegivelLembrete30min({ ...elegivel, telefonePaciente: null }, agora)).toBe("telefone_invalido");
    expect(motivoInelegivelLembrete30min({ ...elegivel, telefonePaciente: "1234" }, agora)).toBe(
      "telefone_invalido"
    );
  });
});

describe("idempotência", () => {
  it("agendamento com aviso já registrado não é reenviado", () => {
    expect(motivoInelegivelLembrete30min({ ...elegivel, lembrete30EnviadoEm: minutos(-10) }, agora)).toBe(
      "ja_enviado"
    );
  });
});

describe("modalidade (TipoSessao.ehOnline)", () => {
  it("usa o tipo do agendamento", () => {
    expect(modalidadeSessao({ ehOnline: true }, { ehOnline: false })).toBe("ONLINE");
    expect(modalidadeSessao({ ehOnline: false }, { ehOnline: true })).toBe("PRESENCIAL");
  });
  it("sem tipo no agendamento, usa o do paciente; sem nenhum, indefinida", () => {
    expect(modalidadeSessao(null, { ehOnline: true })).toBe("ONLINE");
    expect(modalidadeSessao(null, null)).toBeNull();
  });
});

describe("janela de 24h aberta x fechada", () => {
  const base = { primeiroNome: "Ana", hora: "14:30", agora };

  it("janela aberta, online → texto livre igual ao modelo, sem link", () => {
    const plano = planejarEnvioLembrete30min({ ...base, modalidade: "ONLINE", janelaAbertaAte: minutos(60) });
    expect(plano.tipo).toBe("livre");
    expect(plano.texto).toBe(textoLembrete30min("ONLINE", "Ana", "14:30", false));
    expect(plano.texto).toContain("Oiê, Ana! 💜");
    expect(plano.texto).toContain("🕐 *Horário: 14:30*");
    expect(plano.texto).not.toContain(LINK_ENDERECO_PRESENCIAL);
  });

  it("janela aberta, presencial → texto livre com o link no fim", () => {
    const plano = planejarEnvioLembrete30min({ ...base, modalidade: "PRESENCIAL", janelaAbertaAte: minutos(60) });
    expect(plano.tipo).toBe("livre");
    expect(plano.texto.endsWith(`\n\n${LINK_ENDERECO_PRESENCIAL}`)).toBe(true);
    expect(plano.texto).toContain("sessão presencial com a Dra. Pâmela");
  });

  it("janela fechada → modelo aprovado por modalidade, parâmetros nome e hora", () => {
    for (const janelaAbertaAte of [null, minutos(-1), agora]) {
      const online = planejarEnvioLembrete30min({ ...base, modalidade: "ONLINE", janelaAbertaAte });
      expect(online).toMatchObject({
        tipo: "template",
        nomeTemplate: "lembrete_sessao_online",
        parametros: ["Ana", "14:30"],
      });
      const presencial = planejarEnvioLembrete30min({ ...base, modalidade: "PRESENCIAL", janelaAbertaAte });
      expect(presencial).toMatchObject({ tipo: "template", nomeTemplate: "lembrete_sessao_presencial" });
      expect(presencial.texto).not.toContain(LINK_ENDERECO_PRESENCIAL);
    }
  });

  it("janela do telefone: maior entre as conversas do mesmo número normalizado", () => {
    const conversas = [
      { telefone: "5511993944786", janelaAbertaAte: minutos(10) },
      { telefone: "5511993944786", janelaAbertaAte: minutos(90) },
      { telefone: "5511000000000", janelaAbertaAte: minutos(500) },
      { telefone: "5511993944786", janelaAbertaAte: null },
    ];
    expect(janelaDoTelefone("(11) 99394-4786", conversas)).toEqual(minutos(90));
    expect(janelaDoTelefone("11988887777", conversas)).toBeNull();
  });

  it("janela do telefone: wa_id sem o 9º dígito casa com o cadastro (chave do Funil)", () => {
    const conversas = [{ telefone: "551193944786", janelaAbertaAte: minutos(60) }];
    expect(janelaDoTelefone("(11) 99394-4786", conversas)).toEqual(minutos(60));
    expect(janelaDoTelefone("(11) 98394-4786", conversas)).toBeNull();
  });
});

describe("travas", () => {
  it("ATIVO: só \"true\" liga; SOMENTE_TESTE: ausente = true, só \"false\" libera", () => {
    expect(flagsLembrete30min({})).toEqual({ ativo: false, somenteTeste: true });
    expect(flagsLembrete30min({ WHATSAPP_LEMBRETE_30MIN_ATIVO: "1" }).ativo).toBe(false);
    expect(flagsLembrete30min({ WHATSAPP_LEMBRETE_30MIN_ATIVO: "true" }).ativo).toBe(true);
    expect(flagsLembrete30min({ WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE: "false" }).somenteTeste).toBe(false);
    expect(flagsLembrete30min({ WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE: "" }).somenteTeste).toBe(true);
  });

  it("somente teste: só números da lista recebem", () => {
    const numeros = parseNumerosTeste("5511993944786");
    expect(destinatarioPermitidoLembrete30min("11993944786", true, numeros)).toBe(true);
    expect(destinatarioPermitidoLembrete30min("11988887777", true, numeros)).toBe(false);
    expect(destinatarioPermitidoLembrete30min("11988887777", false, numeros)).toBe(true);
  });
});
