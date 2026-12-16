import { describe, expect, it } from "vitest";
import { parseNumerosTeste } from "./canal";
import {
  LINK_ENDERECO_PRESENCIAL,
  codigoReuniaoMeet,
  modeloLinkLembrete30minAtivo,
  textoLembrete30minModeloLink,
  destinatarioPermitidoLembrete30min,
  flagsLembrete30min,
  janelaDoTelefone,
  janelaLembrete30min,
  modalidadeSessao,
  motivoInelegivelLembrete30min,
  modelosV2Lembrete30min,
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

describe("link do Meet (sessão online)", () => {
  const base = { primeiroNome: "Ana", hora: "14:30", agora };
  const link = "https://meet.google.com/abc-defg-hij";
  const fechamento = "\n\nEstaremos te esperando. Tenha uma excelente sessão! ✨";

  it("texto livre com linkMeet → bloco do link antes do fechamento", () => {
    const plano = planejarEnvioLembrete30min({
      ...base,
      modalidade: "ONLINE",
      janelaAbertaAte: minutos(60),
      linkMeet: link,
    });
    expect(plano.tipo).toBe("livre");
    expect(plano.texto).toContain(`minutinho\n\n🔗 *Link da sessão:* ${link}${fechamento}`);
    expect(plano.texto.endsWith(fechamento)).toBe(true);
  });

  it("texto livre sem linkMeet → igual a hoje", () => {
    for (const linkMeet of [null, undefined, "", "   "]) {
      const plano = planejarEnvioLembrete30min({
        ...base,
        modalidade: "ONLINE",
        janelaAbertaAte: minutos(60),
        linkMeet,
      });
      expect(plano.texto).toBe(textoLembrete30min("ONLINE", "Ana", "14:30", false));
      expect(plano.texto).not.toContain("🔗");
    }
  });

  it("presencial ignora o linkMeet", () => {
    const plano = planejarEnvioLembrete30min({
      ...base,
      modalidade: "PRESENCIAL",
      janelaAbertaAte: minutos(60),
      linkMeet: link,
    });
    expect(plano.texto).not.toContain("meet.google.com");
  });

  it("env WHATSAPP_LEMBRETE_30MIN_MODELO_LINK: só \"true\" liga", () => {
    expect(modeloLinkLembrete30minAtivo({})).toBe(false);
    expect(modeloLinkLembrete30minAtivo({ WHATSAPP_LEMBRETE_30MIN_MODELO_LINK: "1" })).toBe(false);
    expect(modeloLinkLembrete30minAtivo({ WHATSAPP_LEMBRETE_30MIN_MODELO_LINK: "true" })).toBe(true);
  });

  it("extrai o código do Meet", () => {
    expect(codigoReuniaoMeet(link)).toBe("abc-defg-hij");
    expect(codigoReuniaoMeet(`${link}?authuser=0`)).toBe("abc-defg-hij");
    expect(codigoReuniaoMeet(`${link}#x`)).toBe("abc-defg-hij");
    expect(codigoReuniaoMeet(`${link}/`)).toBe("abc-defg-hij");
    expect(codigoReuniaoMeet(`  ${link}  `)).toBe("abc-defg-hij");
    expect(codigoReuniaoMeet("https://meet.google.com/")).toBeNull();
    expect(codigoReuniaoMeet("https://meet.google.com/?x=1")).toBeNull();
    expect(codigoReuniaoMeet("https://meet.google.com/lookup/abc")).toBeNull();
    expect(codigoReuniaoMeet("http://meet.google.com/abc-defg-hij")).toBeNull();
    expect(codigoReuniaoMeet("https://zoom.us/j/123")).toBeNull();
    expect(codigoReuniaoMeet(null)).toBeNull();
    expect(codigoReuniaoMeet(undefined)).toBeNull();
  });

  it("janela fechada + env ligada + link do Meet → modelo com botão e texto completo", () => {
    const plano = planejarEnvioLembrete30min({
      ...base,
      modalidade: "ONLINE",
      janelaAbertaAte: null,
      linkMeet: `${link}?authuser=0`,
      modeloLinkAtivo: true,
    });
    expect(plano).toMatchObject({
      tipo: "template",
      nomeTemplate: "lembrete_sessao_online_link",
      parametros: ["Ana", "14:30"],
      sufixoBotaoUrl: "abc-defg-hij",
    });
    expect(plano.texto).toBe(textoLembrete30minModeloLink("Ana", "14:30"));
    expect(plano.texto).toContain(
      `minutinho\n\n🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.${fechamento}`
    );
    expect(plano.texto).toContain("Oiê, Ana! 💜");
    expect(plano.texto).toContain("🕐 *Horário: 14:30*");
    expect(plano.texto.endsWith(fechamento)).toBe(true);
  });

  it("modelo antigo: env desligada, sem link, link fora do padrão ou presencial", () => {
    const casos = [
      { modalidade: "ONLINE" as const, linkMeet: link, modeloLinkAtivo: false },
      { modalidade: "ONLINE" as const, linkMeet: link, modeloLinkAtivo: undefined },
      { modalidade: "ONLINE" as const, linkMeet: null, modeloLinkAtivo: true },
      { modalidade: "ONLINE" as const, linkMeet: "https://zoom.us/j/123", modeloLinkAtivo: true },
    ];
    for (const caso of casos) {
      const plano = planejarEnvioLembrete30min({ ...base, ...caso, janelaAbertaAte: null });
      expect(plano).toMatchObject({ tipo: "template", nomeTemplate: "lembrete_sessao_online" });
      expect(plano.tipo === "template" && plano.sufixoBotaoUrl).toBeFalsy();
      expect(plano.texto).toBe(textoLembrete30min("ONLINE", "Ana", "14:30", false));
    }
    const presencial = planejarEnvioLembrete30min({
      ...base,
      modalidade: "PRESENCIAL",
      janelaAbertaAte: null,
      linkMeet: link,
      modeloLinkAtivo: true,
    });
    expect(presencial).toMatchObject({ tipo: "template", nomeTemplate: "lembrete_sessao_presencial" });
  });
});

describe("lembrete de 30 min: modelos _v2", () => {
  const agoraV2 = new Date("2026-12-16T17:00:00Z");
  const base = { primeiroNome: "Ana", hora: "14:30", agora: agoraV2, janelaAbertaAte: null };
  const link = "https://meet.google.com/abc-defg-hij";

  it("variáveis desligadas por padrão", () => {
    expect(modelosV2Lembrete30min({})).toEqual({ onlineLinkV2: false, presencialV2: false });
    expect(
      modelosV2Lembrete30min({
        WHATSAPP_LEMBRETE_30MIN_ONLINE_LINK_V2_ATIVO: "true",
        WHATSAPP_LEMBRETE_30MIN_PRESENCIAL_V2_ATIVO: "true",
      })
    ).toEqual({ onlineLinkV2: true, presencialV2: true });
  });

  it("online com link e v2 → lembrete_sessao_online_link_v2, linha do botão no fim (sem a do meio)", () => {
    const plano = planejarEnvioLembrete30min({
      ...base,
      modalidade: "ONLINE",
      linkMeet: link,
      modeloLinkAtivo: true,
      modelosV2: { onlineLinkV2: true, presencialV2: false },
    });
    expect(plano).toMatchObject({ tipo: "template", nomeTemplate: "lembrete_sessao_online_link_v2", sufixoBotaoUrl: "abc-defg-hij" });
    expect(plano.texto.endsWith("Tenha uma excelente sessão! ✨\n\n👇 Toque no botão abaixo para acessar.")).toBe(true);
    expect(plano.texto).not.toContain("é só tocar no botão abaixo para entrar");
    // Sem a v2: o modelo atual.
    const atual = planejarEnvioLembrete30min({ ...base, modalidade: "ONLINE", linkMeet: link, modeloLinkAtivo: true });
    expect(atual).toMatchObject({ nomeTemplate: "lembrete_sessao_online_link" });
  });

  it("presencial com v2 → lembrete_sessao_presencial_v2 com \"ver como chegar\"; sem v2 → atual", () => {
    const plano = planejarEnvioLembrete30min({ ...base, modalidade: "PRESENCIAL", modelosV2: { onlineLinkV2: false, presencialV2: true } });
    expect(plano).toMatchObject({ tipo: "template", nomeTemplate: "lembrete_sessao_presencial_v2", parametros: ["Ana", "14:30"] });
    expect(plano.texto.endsWith("Tenha uma excelente sessão! ✨\n\n👇 Toque no botão abaixo para ver como chegar.")).toBe(true);
    expect(planejarEnvioLembrete30min({ ...base, modalidade: "PRESENCIAL" })).toMatchObject({ nomeTemplate: "lembrete_sessao_presencial" });
    // A v2 do presencial não muda o online sem link.
    expect(planejarEnvioLembrete30min({ ...base, modalidade: "ONLINE", modelosV2: { onlineLinkV2: true, presencialV2: true } })).toMatchObject({
      nomeTemplate: "lembrete_sessao_online",
    });
  });
});
