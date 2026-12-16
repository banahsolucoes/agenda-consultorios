import { describe, expect, it } from "vitest";
import { houveMensagemHumanaRecente } from "@/lib/ia/leadRegras";
import { handoffPendente } from "@/lib/ia/pacienteRegras";
import { camposAoMudarInicio } from "@/lib/agendamentoInicio";
import {
  TEMPLATE_SESSAO_COMECANDO,
  TIPO_MENSAGEM_SESSAO_COMECANDO,
  janelaSessaoComecando,
  modeloSessaoComecandoV2Ativo,
  motivoPularSessaoComecando,
  planejarSessaoComecando,
  sessaoComecandoAtivo,
  type AgendamentoSessaoComecando,
} from "./sessaoComecando";

const agora = new Date("2026-12-11T17:00:00Z"); // 14h em SP
const min = (m: number) => new Date(agora.getTime() + m * 60_000);
const ag = (extra: Partial<AgendamentoSessaoComecando> = {}): AgendamentoSessaoComecando => ({
  inicio: min(2),
  status: "AGENDADA",
  confirmada: true,
  arquivada: false,
  pacienteId: "p1",
  sessaoComecandoEnviadoEm: null,
  telefonePaciente: "5511988887777",
  tipoSessao: { ehOnline: true },
  tipoSessaoPaciente: null,
  linkMeet: "https://meet.google.com/abc-defg-hij",
  ...extra,
});

describe("flag", () => {
  it("WHATSAPP_SESSAO_COMECANDO_ATIVO: padrão desligado, só \"true\" liga", () => {
    expect(sessaoComecandoAtivo({})).toBe(false);
    expect(sessaoComecandoAtivo({ WHATSAPP_SESSAO_COMECANDO_ATIVO: "false" })).toBe(false);
    expect(sessaoComecandoAtivo({ WHATSAPP_SESSAO_COMECANDO_ATIVO: "true" })).toBe(true);
  });
});

describe("janela de 1 a 3 minutos", () => {
  it("limites inclusivos", () => {
    expect(janelaSessaoComecando(agora)).toEqual({ inicio: min(1), fim: min(3) });
    expect(motivoPularSessaoComecando(ag({ inicio: min(1) }), agora)).toBeNull();
    expect(motivoPularSessaoComecando(ag({ inicio: min(3) }), agora)).toBeNull();
    expect(motivoPularSessaoComecando(ag({ inicio: min(0.5) }), agora)).toBe("fora_da_janela");
    expect(motivoPularSessaoComecando(ag({ inicio: min(4) }), agora)).toBe("fora_da_janela");
  });
});

describe("quem recebe", () => {
  it("online, confirmada, agendada, com telefone e link no padrão", () => {
    expect(motivoPularSessaoComecando(ag(), agora)).toBeNull();
  });
  it("fica de fora: não confirmada, cancelada, a remarcar, arquivada, mentoria, já enviado, telefone inválido", () => {
    expect(motivoPularSessaoComecando(ag({ confirmada: false }), agora)).toBe("nao_confirmada");
    expect(motivoPularSessaoComecando(ag({ status: "CANCELADA" }), agora)).toBe("nao_agendada");
    expect(motivoPularSessaoComecando(ag({ status: "REAGENDADA" }), agora)).toBe("nao_agendada");
    expect(motivoPularSessaoComecando(ag({ arquivada: true }), agora)).toBe("arquivada");
    expect(motivoPularSessaoComecando(ag({ pacienteId: null }), agora)).toBe("sem_paciente");
    expect(motivoPularSessaoComecando(ag({ sessaoComecandoEnviadoEm: min(-1) }), agora)).toBe("ja_enviado");
    expect(motivoPularSessaoComecando(ag({ telefonePaciente: null }), agora)).toBe("telefone_invalido");
    expect(motivoPularSessaoComecando(ag({ telefonePaciente: "123" }), agora)).toBe("telefone_invalido");
  });
  it("presencial ou sem tipo: não recebe; sem tipo na sessão vale o do paciente", () => {
    expect(motivoPularSessaoComecando(ag({ tipoSessao: { ehOnline: false } }), agora)).toBe("nao_online");
    expect(motivoPularSessaoComecando(ag({ tipoSessao: null, tipoSessaoPaciente: null }), agora)).toBe("nao_online");
    expect(motivoPularSessaoComecando(ag({ tipoSessao: null, tipoSessaoPaciente: { ehOnline: true } }), agora)).toBeNull();
  });
  it("sem link ou link fora do padrão: não envia", () => {
    expect(motivoPularSessaoComecando(ag({ linkMeet: null }), agora)).toBe("sem_link");
    expect(motivoPularSessaoComecando(ag({ linkMeet: "  " }), agora)).toBe("sem_link");
    expect(motivoPularSessaoComecando(ag({ linkMeet: "https://zoom.us/j/123" }), agora)).toBe("link_fora_do_padrao");
  });
});

describe("plano de envio", () => {
  it("sempre o modelo sessao_comecando, com o primeiro nome e o código do Meet no botão", () => {
    expect(planejarSessaoComecando("Ana", "https://meet.google.com/abc-defg-hij?authuser=0")).toEqual({
      nomeTemplate: TEMPLATE_SESSAO_COMECANDO,
      parametros: ["Ana"],
      sufixoBotaoUrl: "abc-defg-hij",
      texto:
        "*Sessão da Fono Pâmela Rachid*\nOlá, Ana! ✨ Sua sessão com a Dra. Pâmela já vai começar. Clique abaixo e aguarde a liberação para entrar na sala. Até já! 💜\n[botão Acessar a Sessão: https://meet.google.com/abc-defg-hij?authuser=0]",
    });
  });
});

describe("regras gerais", () => {
  it("sessão que muda de início perde a marca de enviado", () => {
    expect(camposAoMudarInicio(agora, min(60))).toMatchObject({ sessaoComecandoEnviadoEm: null });
  });

  it("envio automático: não conta como \"equipe escreveu\" nem como resposta da equipe a um encaminhamento", () => {
    const aviso = { direcao: "saida", respondidaPorIa: false, tipo: TIPO_MENSAGEM_SESSAO_COMECANDO, criadoEm: min(-1) };
    expect(houveMensagemHumanaRecente([aviso], agora)).toBe(false);
    const ia = { direcao: "saida", respondidaPorIa: true, tipo: "livre", criadoEm: min(-30) };
    expect(handoffPendente("aguardando_humano", [ia, aviso])).toBe(true);
  });
});

describe("sessao_comecando_v2", () => {
  it("flag desligada por padrão; ligada → _v2, mesmo cabeçalho e botão, linha do botão no fim", () => {
    expect(modeloSessaoComecandoV2Ativo({})).toBe(false);
    expect(modeloSessaoComecandoV2Ativo({ WHATSAPP_SESSAO_COMECANDO_V2_ATIVO: "true" })).toBe(true);
    expect(planejarSessaoComecando("Ana", "https://meet.google.com/abc-defg-hij", true)).toEqual({
      nomeTemplate: "sessao_comecando_v2",
      parametros: ["Ana"],
      sufixoBotaoUrl: "abc-defg-hij",
      texto:
        "*Sessão da Fono Pâmela Rachid*\nOlá, Ana! ✨ Sua sessão com a Dra. Pâmela já vai começar. Aguarde a liberação para entrar na sala. Até já! 💜\n\n👇 Toque no botão abaixo para acessar.\n[botão Acessar a Sessão: https://meet.google.com/abc-defg-hij]",
    });
  });
});
