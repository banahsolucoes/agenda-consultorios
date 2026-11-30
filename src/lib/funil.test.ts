import { describe, expect, it } from "vitest";
import {
  type ConversaFunil,
  type PacienteFunil,
  type SessaoFunil,
  casarPacienteDoLead,
  chaveTelefoneFunil,
  etapaAutomaticaDoCartao,
  etapaLeadAutomatica,
  etapaManualValida,
  etapaPacienteAutomatica,
  fimValidade,
  indexarPacientesPorTelefone,
  montarFunil,
  resumoPlano,
  sessaoReferencia,
  ultimoEventoLead,
  ultimoEventoPaciente,
} from "./funil";

const DIA = 24 * 60 * 60 * 1000;
const agora = new Date("2026-11-29T15:00:00Z");
const diasAtras = (n: number) => new Date(agora.getTime() - n * DIA);
const diasDepois = (n: number) => new Date(agora.getTime() + n * DIA);

const semManual = { funilEtapaManual: null, funilMotivo: null, funilEtapaManualEm: null };

function sessao(pacoteId: string, inicio: Date, status = "AGENDADA", extra: Partial<SessaoFunil> = {}): SessaoFunil {
  return { pacoteId, inicio, status, arquivada: false, criadoEm: diasAtras(60), ehAtendimentoUnico: false, ...extra };
}

function paciente(extra: Partial<PacienteFunil> = {}): PacienteFunil {
  return {
    id: "p1",
    nome: "Ana Souza",
    telefone: "(11) 98765-4321",
    criadoEm: diasAtras(60),
    pacotes: [],
    sessoes: [],
    ...semManual,
    ...extra,
  };
}

// Trimestral começado há 30 dias: 12 sessões, 4 consumidas, 8 a realizar.
function trimestral(id = "pc1", inicioHaDias = 30, aRealizar = 8, consumidas = 4) {
  const pacote = { id, tipo: "TRIMESTRAL", status: "ATIVO", dataInicial: diasAtras(inicioHaDias), criadoEm: diasAtras(inicioHaDias) };
  const sessoes = [
    ...Array.from({ length: consumidas }, (_, i) => sessao(id, diasAtras(28 - i * 7), "REALIZADA")),
    ...Array.from({ length: aRealizar }, (_, i) => sessao(id, diasDepois(1 + i * 7))),
  ];
  return { pacote, sessoes };
}

function avaliacao(pacoteId: string, inicio: Date, status = "AGENDADA"): { pacote: PacienteFunil["pacotes"][number]; sessoes: SessaoFunil[] } {
  return {
    pacote: { id: pacoteId, tipo: "AVULSA", status: "ATIVO", dataInicial: inicio, criadoEm: diasAtras(2) },
    sessoes: [sessao(pacoteId, inicio, status, { ehAtendimentoUnico: true, criadoEm: diasAtras(2) })],
  };
}

function conversa(extra: Partial<ConversaFunil> = {}): ConversaFunil {
  return {
    id: "c1",
    telefone: "5511987654321",
    pacienteId: null,
    estado: "aberta",
    criadoEm: diasAtras(3),
    ultimaMensagemEm: diasAtras(1),
    leadOrigem: null,
    leadNome: null,
    leadCta: null,
    contatoNome: null,
    ultimaEntradaEm: diasAtras(1),
    ultimaSaidaEm: diasAtras(1),
    humanoRespondeu: false,
    ...semManual,
    ...extra,
  };
}

describe("chaveTelefoneFunil (casamento por telefone)", () => {
  it("máscara, DDI e nono dígito dão a mesma chave", () => {
    const chave = chaveTelefoneFunil("(11) 98765-4321");
    expect(chave).toBe(chaveTelefoneFunil("5511987654321"));
    expect(chave).toBe(chaveTelefoneFunil("551187654321")); // wa_id sem o nono dígito
    expect(chave).toBe(chaveTelefoneFunil("+55 11 98765-4321"));
  });

  it("telefone vazio ou inválido → null", () => {
    expect(chaveTelefoneFunil(null)).toBeNull();
    expect(chaveTelefoneFunil("123")).toBeNull();
  });
});

describe("casarPacienteDoLead", () => {
  it("pacienteId da conversa vem antes do telefone", () => {
    const a = paciente({ id: "a", telefone: "11 90000-0000" });
    const b = paciente({ id: "b" });
    const achado = casarPacienteDoLead(
      { pacienteId: "a", telefone: "5511987654321" },
      new Map([["a", a], ["b", b]]),
      indexarPacientesPorTelefone([a, b]),
      agora
    );
    expect(achado?.id).toBe("a");
  });

  it("casa pelo telefone normalizado quando a conversa não tem pacienteId", () => {
    const p = paciente();
    expect(casarPacienteDoLead({ pacienteId: null, telefone: "551187654321" }, new Map([["p1", p]]), indexarPacientesPorTelefone([p]), agora)?.id).toBe("p1");
  });

  it("dois pacientes com o mesmo telefone: prefere o com avaliação futura, depois o mais recente", () => {
    const av = avaliacao("av", diasDepois(2));
    const antigo = paciente({ id: "antigo", criadoEm: diasAtras(100), pacotes: [av.pacote], sessoes: av.sessoes });
    const novo = paciente({ id: "novo", criadoEm: diasAtras(1) });
    const idx = indexarPacientesPorTelefone([antigo, novo]);
    const porId = new Map([["antigo", antigo], ["novo", novo]]);
    expect(casarPacienteDoLead({ pacienteId: null, telefone: "5511987654321" }, porId, idx, agora)?.id).toBe("antigo");
    const semAv = paciente({ id: "antigo", criadoEm: diasAtras(100) });
    const idx2 = indexarPacientesPorTelefone([semAv, novo]);
    expect(casarPacienteDoLead({ pacienteId: null, telefone: "5511987654321" }, new Map([["antigo", semAv], ["novo", novo]]), idx2, agora)?.id).toBe("novo");
  });

  it("sem paciente com o telefone → null", () => {
    expect(casarPacienteDoLead({ pacienteId: null, telefone: "5521999990000" }, new Map(), new Map(), agora)).toBeNull();
  });
});

describe("etapaLeadAutomatica (colunas de Leads)", () => {
  const base = { avaliacaoEm: null, estado: "aberta", humanoRespondeu: false, ultimaAtividadeEm: diasAtras(1), agora };

  it("sem passagem para a equipe → 1º contato", () => {
    expect(etapaLeadAutomatica(base).etapa).toBe("PRIMEIRO_CONTATO");
  });

  it("aguardando_humano ou humano respondeu → Aguardando equipe", () => {
    expect(etapaLeadAutomatica({ ...base, estado: "aguardando_humano" }).etapa).toBe("AGUARDANDO_EQUIPE");
    expect(etapaLeadAutomatica({ ...base, humanoRespondeu: true }).etapa).toBe("AGUARDANDO_EQUIPE");
  });

  it("conversa encerrada (ENCERRAR / AGORA NÃO) → Perdido", () => {
    expect(etapaLeadAutomatica({ ...base, estado: "fechada" })).toEqual({ etapa: "PERDIDO", motivo: "conversa encerrada" });
  });

  it("avaliação futura ganha de tudo", () => {
    expect(etapaLeadAutomatica({ ...base, estado: "fechada", avaliacaoEm: diasDepois(2) }).etapa).toBe("AVALIACAO_AGENDADA");
    expect(etapaLeadAutomatica({ ...base, ultimaAtividadeEm: diasAtras(90), avaliacaoEm: diasDepois(2) }).etapa).toBe("AVALIACAO_AGENDADA");
  });

  it("sem mensagem há mais de 30 dias → Perdido 'sem resposta há 30 dias'", () => {
    expect(etapaLeadAutomatica({ ...base, estado: "aguardando_humano", ultimaAtividadeEm: diasAtras(31) })).toEqual({
      etapa: "PERDIDO",
      motivo: "sem resposta há 30 dias",
    });
  });

  it("exatamente 30 dias ainda não é parado", () => {
    expect(etapaLeadAutomatica({ ...base, ultimaAtividadeEm: diasAtras(30) }).etapa).toBe("PRIMEIRO_CONTATO");
  });
});

describe("etapaPacienteAutomatica (colunas de Pacientes)", () => {
  it("pacote ativo com sessões e dentro da validade → Pacote ativo", () => {
    const t = trimestral();
    expect(etapaPacienteAutomatica({ pacotes: [t.pacote], sessoes: t.sessoes }, agora)).toEqual({ etapa: "PACOTE_ATIVO", motivo: null });
  });

  it("2 ou menos sessões restantes → Renovação", () => {
    const t = trimestral("pc1", 30, 2, 10);
    expect(etapaPacienteAutomatica({ pacotes: [t.pacote], sessoes: t.sessoes }, agora)).toEqual({ etapa: "RENOVACAO", motivo: "2 sessões restantes" });
  });

  it("validade vencendo em até 7 dias → Renovação (trimestral: dataInicial + 90 dias)", () => {
    const t = trimestral("pc1", 85, 5, 7);
    expect(fimValidade(t.pacote)?.getTime()).toBe(diasDepois(5).getTime());
    expect(etapaPacienteAutomatica({ pacotes: [t.pacote], sessoes: t.sessoes }, agora).etapa).toBe("RENOVACAO");
  });

  it("validade: mensal 30, bimestral 60, AVULSA e PERSONALIZADO sem validade", () => {
    const d = diasAtras(0);
    expect(fimValidade({ tipo: "MENSAL", dataInicial: d })?.getTime()).toBe(d.getTime() + 30 * DIA);
    expect(fimValidade({ tipo: "BIMESTRAL", dataInicial: d })?.getTime()).toBe(d.getTime() + 60 * DIA);
    expect(fimValidade({ tipo: "AVULSA", dataInicial: d })).toBeNull();
    expect(fimValidade({ tipo: "PERSONALIZADO", dataInicial: d })).toBeNull();
  });

  it("férias coletivas: validadeExtraDias soma à validade sem mexer em dataInicial", () => {
    const d = diasAtras(0);
    expect(fimValidade({ tipo: "TRIMESTRAL", dataInicial: d, validadeExtraDias: 21 })?.getTime()).toBe(d.getTime() + 111 * DIA);
    expect(fimValidade({ tipo: "PERSONALIZADO", dataInicial: d, validadeExtraDias: 21 })).toBeNull();
  });

  it("férias coletivas: trimestral vencido há 5 dias volta a ser vigente com +21 dias", () => {
    const t = trimestral("pc1", 95, 3, 9);
    const estendido = { ...t.pacote, validadeExtraDias: 21 };
    expect(etapaPacienteAutomatica({ pacotes: [estendido], sessoes: t.sessoes }, agora).etapa).not.toBe("ENCERRADO");
  });

  it("validade vencida com sessões sobrando → Encerrado", () => {
    const t = trimestral("pc1", 95, 3, 9);
    expect(etapaPacienteAutomatica({ pacotes: [t.pacote], sessoes: t.sessoes }, agora).etapa).toBe("ENCERRADO");
  });

  it("PERSONALIZADO antigo com sessões → não vence pela data", () => {
    const pacote = { id: "pp", tipo: "PERSONALIZADO", status: "ATIVO", dataInicial: diasAtras(200), criadoEm: diasAtras(200) };
    const sessoes = [1, 2, 3, 4].map((i) => sessao("pp", diasDepois(i * 7)));
    expect(etapaPacienteAutomatica({ pacotes: [pacote], sessoes }, agora).etapa).toBe("PACOTE_ATIVO");
  });

  it("pacote finalizado ou cancelado, sem ativo novo → Encerrado", () => {
    const t = trimestral();
    expect(etapaPacienteAutomatica({ pacotes: [{ ...t.pacote, status: "FINALIZADO" }], sessoes: t.sessoes }, agora).etapa).toBe("ENCERRADO");
    expect(etapaPacienteAutomatica({ pacotes: [{ ...t.pacote, status: "CANCELADO" }], sessoes: t.sessoes }, agora).etapa).toBe("ENCERRADO");
  });

  it("renovou: pacote antigo com 1 sessão + novo cheio → Pacote ativo (soma os vigentes)", () => {
    const antigo = trimestral("antigo", 80, 1, 11);
    const novo = trimestral("novo", -5, 12, 0);
    expect(etapaPacienteAutomatica({ pacotes: [antigo.pacote, novo.pacote], sessoes: [...antigo.sessoes, ...novo.sessoes] }, agora).etapa).toBe("PACOTE_ATIVO");
  });

  it("avaliação não conta como pacote de tratamento", () => {
    const av = avaliacao("av", diasDepois(2));
    expect(etapaPacienteAutomatica({ pacotes: [av.pacote], sessoes: av.sessoes }, agora).etapa).toBe("ENCERRADO");
  });

  it("cartão: plano · consumidas/total e próxima sessão", () => {
    const t = trimestral("pc1", 30, 8, 4);
    const p = { pacotes: [t.pacote], sessoes: [...t.sessoes, sessao("pc1", diasDepois(3), "CANCELADA")] };
    expect(resumoPlano(p, agora)).toBe("Trimestral · 4/12");
    expect(sessaoReferencia(p, agora)).toEqual({ rotulo: "Próxima sessão", data: diasDepois(1) });
  });

  it("cartão: sem próxima, mostra a última sessão", () => {
    const sessoes = [sessao("pc1", diasAtras(10), "REALIZADA"), sessao("pc1", diasAtras(3), "CANCELADA")];
    expect(sessaoReferencia({ sessoes }, agora)).toEqual({ rotulo: "Última sessão", data: diasAtras(10) });
  });
});

describe("etapa manual (prioridade e eventos que a limpam)", () => {
  const manual = (etapa: string, em: Date, motivo: string | null = null) => ({
    funilEtapaManual: etapa,
    funilMotivo: motivo,
    funilEtapaManualEm: em,
  });

  it("vale enquanto não há evento depois dela", () => {
    expect(etapaManualValida(manual("PERDIDO", diasAtras(1), "achou caro"), diasAtras(2), "leads")).toEqual({ etapa: "PERDIDO", motivo: "achou caro" });
    expect(etapaManualValida(manual("PERDIDO", diasAtras(1)), null, "leads")?.etapa).toBe("PERDIDO");
  });

  it("evento novo depois da etapa manual → automático volta a valer", () => {
    expect(etapaManualValida(manual("PERDIDO", diasAtras(2)), diasAtras(1), "leads")).toBeNull();
  });

  it("etapa de outra faixa não vale", () => {
    expect(etapaManualValida(manual("EM_ESPERA", diasAtras(1)), null, "leads")).toBeNull();
    expect(etapaManualValida(manual("PERDIDO", diasAtras(1)), null, "pacientes")).toBeNull();
  });

  it("eventos do lead: mensagem de entrada nova ou agendamento novo do paciente casado", () => {
    const p = paciente({ sessoes: [sessao("x", diasDepois(3), "AGENDADA", { criadoEm: diasAtras(1) })] });
    expect(ultimoEventoLead({ ultimaEntradaEm: diasAtras(5) }, p)).toEqual(diasAtras(1));
    expect(ultimoEventoLead({ ultimaEntradaEm: diasAtras(5) }, null)).toEqual(diasAtras(5));
  });

  it("eventos do paciente: pacote novo ou agendamento novo", () => {
    const t = trimestral("pc1", 30);
    const p = { pacotes: [{ ...t.pacote, criadoEm: diasAtras(1) }], sessoes: t.sessoes };
    expect(ultimoEventoPaciente(p)).toEqual(diasAtras(1));
  });

  it("montarFunil: manual Perdido ganha do automático; mensagem nova limpa", () => {
    const c = conversa({ ...manual("PERDIDO", diasAtras(1), "sem interesse"), ultimaEntradaEm: diasAtras(2) });
    let lead = montarFunil({ conversas: [c], pacientes: [], agora }).leads[0];
    expect(lead).toMatchObject({ etapa: "PERDIDO", manual: true, motivo: "sem interesse" });

    lead = montarFunil({ conversas: [{ ...c, ultimaEntradaEm: diasAtras(0.5) }], pacientes: [], agora }).leads[0];
    expect(lead).toMatchObject({ etapa: "PRIMEIRO_CONTATO", manual: false });
  });

  it("montarFunil: paciente Em espera manual; pacote novo limpa", () => {
    const t = trimestral();
    const p = paciente({ pacotes: [t.pacote], sessoes: t.sessoes, ...manual("EM_ESPERA", diasAtras(1), "viajando") });
    expect(montarFunil({ conversas: [], pacientes: [p], agora }).pacientes[0]).toMatchObject({ etapa: "EM_ESPERA", manual: true, motivo: "viajando" });

    const novo = trimestral("pc2", -10, 12, 0);
    const p2 = { ...p, pacotes: [t.pacote, { ...novo.pacote, criadoEm: diasAtras(0.5) }], sessoes: [...t.sessoes, ...novo.sessoes] };
    expect(montarFunil({ conversas: [], pacientes: [p2], agora }).pacientes[0]).toMatchObject({ etapa: "PACOTE_ATIVO", manual: false });
  });

  it("lead parado há 30 dias com etapa manual válida fica na etapa manual", () => {
    const c = conversa({ ...manual("AGUARDANDO_EQUIPE", diasAtras(1)), ultimaEntradaEm: diasAtras(40), ultimaSaidaEm: diasAtras(40), ultimaMensagemEm: diasAtras(40) });
    expect(montarFunil({ conversas: [c], pacientes: [], agora }).leads[0].etapa).toBe("AGUARDANDO_EQUIPE");
  });

  it("etapaAutomaticaDoCartao ignora a etapa manual", () => {
    const c = conversa({ ...manual("PERDIDO", diasAtras(0.1)), estado: "aguardando_humano" });
    expect(etapaAutomaticaDoCartao({ alvo: "conversa", id: "c1", faixa: "leads" }, { conversas: [c], pacientes: [], agora })).toBe("AGUARDANDO_EQUIPE");
  });
});

describe("montarFunil (faixas)", () => {
  it("lead que virou paciente (pacote de tratamento) sai de Leads e aparece em Pacientes", () => {
    const t = trimestral();
    const p = paciente({ pacotes: [t.pacote], sessoes: t.sessoes });
    const funil = montarFunil({ conversas: [conversa()], pacientes: [p], agora });
    expect(funil.leads).toHaveLength(0);
    expect(funil.pacientes.map((x) => x.id)).toEqual(["p1"]);
  });

  it("lead com avaliação futura → Avaliação agendada, sem cartão duplicado do paciente", () => {
    const av = avaliacao("av", diasDepois(2));
    const p = paciente({ pacotes: [av.pacote], sessoes: av.sessoes });
    const funil = montarFunil({ conversas: [conversa({ leadOrigem: "planilha", leadNome: "Ana", leadCta: "voz" })], pacientes: [p], agora });
    expect(funil.leads).toHaveLength(1);
    expect(funil.leads[0]).toMatchObject({ alvo: "conversa", etapa: "AVALIACAO_AGENDADA", subtitulo: "Planilha · voz", nome: "Ana", pacienteId: "p1" });
    expect(funil.pacientes).toHaveLength(0);
  });

  it("paciente sem conversa, sem tratamento e com avaliação futura → Leads 'Cadastrado na agenda'", () => {
    const av = avaliacao("av", diasDepois(2));
    const p = paciente({ telefone: null, pacotes: [av.pacote], sessoes: av.sessoes });
    const funil = montarFunil({ conversas: [], pacientes: [p], agora });
    expect(funil.leads[0]).toMatchObject({
      alvo: "paciente",
      etapa: "AVALIACAO_AGENDADA",
      subtitulo: "Cadastrado na agenda",
      rotuloData: "Avaliação",
      pacienteId: "p1",
      conversaId: null,
    });
  });

  it("paciente só com avaliação passada e sem conversa → fora do Funil", () => {
    const av = avaliacao("av", diasAtras(2), "REALIZADA");
    const funil = montarFunil({ conversas: [], pacientes: [paciente({ pacotes: [av.pacote], sessoes: av.sessoes })], agora });
    expect(funil.leads).toHaveLength(0);
    expect(funil.pacientes).toHaveLength(0);
  });

  it("avaliação arquivada ou cancelada não conta", () => {
    const av = avaliacao("av", diasDepois(2), "CANCELADA");
    const arq = avaliacao("av2", diasDepois(2));
    arq.sessoes[0].arquivada = true;
    for (const a of [av, arq]) {
      expect(montarFunil({ conversas: [], pacientes: [paciente({ pacotes: [a.pacote], sessoes: a.sessoes })], agora }).leads).toHaveLength(0);
    }
  });

  it("nome: leadNome > contatoNome > paciente > telefone; origem 'Escreveu no WhatsApp'", () => {
    expect(montarFunil({ conversas: [conversa({ contatoNome: "Bia" })], pacientes: [], agora }).leads[0]).toMatchObject({ nome: "Bia", subtitulo: "Escreveu no WhatsApp" });
    expect(montarFunil({ conversas: [conversa()], pacientes: [], agora }).leads[0].nome).toBe("+5511987654321");
  });

  it("lead Perdido que escreveu depois da última saída → mensagemNova", () => {
    const c = conversa({ estado: "fechada", ultimaSaidaEm: diasAtras(3), ultimaEntradaEm: diasAtras(1) });
    expect(montarFunil({ conversas: [c], pacientes: [], agora }).leads[0]).toMatchObject({ etapa: "PERDIDO", mensagemNova: true });
  });
});
