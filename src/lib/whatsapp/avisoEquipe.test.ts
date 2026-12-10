import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({ conversaWhatsapp: { findFirst: vi.fn() } }));
const envio = vi.hoisted(() => ({ enviarMensagemLivre: vi.fn(), enviarTemplateCorpo: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);

import {
  TEMPLATE_AVISO_EQUIPE,
  decidirFormaEnvioAviso,
  ehNumeroAvisoEquipe,
  enviarAvisoEquipe,
  falhasDeAvisoEquipe,
  numerosAvisoEquipe,
  parametrosModeloAviso,
  variantesTelefone,
} from "./avisoEquipe";

const AVISO = "⚠️ Lead para atendimento humano\nNome: Wesley\nTelefone: 5563999992508\nResumo: quer agendar\nonline, manhã";
const NOVO = "5511950329645";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  envio.enviarMensagemLivre.mockResolvedValue({ sucesso: true, wamid: "w1" });
  envio.enviarTemplateCorpo.mockResolvedValue({ sucesso: true, wamid: "w2" });
});

describe("WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO com vários números", () => {
  it("aceita lista separada por vírgula (ou ;), com ou sem máscara, normaliza e tira repetidos", () => {
    expect(numerosAvisoEquipe({ WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: "5511950329645, (11) 98888-7777;5511950329645" })).toEqual([
      NOVO,
      "5511988887777",
    ]);
  });

  it("um número só continua funcionando; vazio ou ausente = nenhum", () => {
    expect(numerosAvisoEquipe({ WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: NOVO })).toEqual([NOVO]);
    expect(numerosAvisoEquipe({ WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: " " })).toEqual([]);
    expect(numerosAvisoEquipe({})).toEqual([]);
  });

  it("ignora item inválido sem perder os outros", () => {
    expect(numerosAvisoEquipe({ WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: "123, 5511950329645" })).toEqual([NOVO]);
  });
});

describe("número de aviso (com e sem o nono dígito)", () => {
  it("variantes do celular BR", () => {
    expect(variantesTelefone(NOVO)).toEqual([NOVO, "551150329645"]);
    expect(variantesTelefone("551150329645")).toEqual(["551150329645", NOVO]);
  });

  it("reconhece o remetente como número de aviso", () => {
    const env = { WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: `5511988887777,${NOVO}` };
    expect(ehNumeroAvisoEquipe(NOVO, env)).toBe(true);
    expect(ehNumeroAvisoEquipe("551150329645", env)).toBe(true);
    expect(ehNumeroAvisoEquipe("5563999992508", env)).toBe(false);
  });
});

describe("forma de envio", () => {
  it("janela aberta → texto livre; fechada → modelo se ligado, senão texto livre com alerta", () => {
    expect(decidirFormaEnvioAviso({ janelaAberta: true, modeloAtivo: true })).toBe("livre");
    expect(decidirFormaEnvioAviso({ janelaAberta: true, modeloAtivo: false })).toBe("livre");
    expect(decidirFormaEnvioAviso({ janelaAberta: false, modeloAtivo: true })).toBe("modelo");
    expect(decidirFormaEnvioAviso({ janelaAberta: false, modeloAtivo: false })).toBe("livre_janela_fechada");
  });
});

describe("parâmetros do modelo aviso_equipe_atendimento", () => {
  it("nome, telefone e motivo numa linha só (a Meta recusa quebra de linha)", () => {
    expect(parametrosModeloAviso(AVISO)).toEqual([
      "Wesley",
      "5563999992508",
      "Lead para atendimento humano | Resumo: quer agendar | online, manhã",
    ]);
  });

  it("formato do modo AGENDA (Paciente:) e do Google (Clínica:)", () => {
    expect(parametrosModeloAviso('⚠️ Atendimento humano necessário\nPaciente: Ana\nTelefone: 5511\nMensagem: "posso remarcar?"')[0]).toBe("Ana");
    const google = parametrosModeloAviso("⚠️ Conexão Google caiu\nClínica: Fono Pâmela Rachid\nAvisado por: Daiane");
    expect(google).toEqual(["Fono Pâmela Rachid", "não informado", "Conexão Google caiu | Avisado por: Daiane"]);
  });

  it("nunca manda parâmetro vazio e corta texto longo", () => {
    const [nome, , motivo] = parametrosModeloAviso(`⚠️ X\nNome: \nTelefone: 1\nResumo: ${"a".repeat(500)}`);
    expect(nome).toBe("não informado");
    expect(Array.from(motivo).length).toBe(300);
    expect(motivo.endsWith("…")).toBe(true);
  });
});

describe("enviarAvisoEquipe", () => {
  const env = (extra: Record<string, string> = {}) => ({ WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: NOVO, ...extra });

  it("janela aberta com o número da agenda: texto livre completo", async () => {
    prisma.conversaWhatsapp.findFirst.mockResolvedValue({ id: "c1" });
    const r = await enviarAvisoEquipe(AVISO, env({ WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO: "true" }));
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith(NOVO, AVISO);
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
    expect(r).toEqual([{ numero: NOVO, forma: "livre", sucesso: true, erro: undefined }]);
    // janela procurada só no número da agenda (canalWhatsAppId null), com as duas formas do celular
    expect(prisma.conversaWhatsapp.findFirst.mock.calls[0][0].where).toMatchObject({
      telefone: { in: [NOVO, "551150329645"] },
      canalWhatsAppId: null,
    });
  });

  it("janela fechada + modelo ligado: envia o modelo de Utilidade", async () => {
    prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
    const r = await enviarAvisoEquipe(AVISO, env({ WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO: "true" }));
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(NOVO, TEMPLATE_AVISO_EQUIPE, parametrosModeloAviso(AVISO));
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(r[0]).toMatchObject({ forma: "modelo", sucesso: true });
  });

  it("janela fechada + modelo desligado (padrão): tenta texto livre e loga o alerta", async () => {
    prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
    const r = await enviarAvisoEquipe(AVISO, env());
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith(NOVO, AVISO);
    expect(r[0]).toMatchObject({ forma: "livre_janela_fechada" });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("janela de 24h FECHADA"), expect.anything());
  });

  it("modelo recusado (ex.: ainda não aprovado): cai para o texto livre e loga", async () => {
    prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
    envio.enviarTemplateCorpo.mockResolvedValue({ sucesso: false, erro: "(#132001) Template name does not exist" });
    await enviarAvisoEquipe(AVISO, env({ WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO: "true" }));
    expect(envio.enviarMensagemLivre).toHaveBeenCalledWith(NOVO, AVISO);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("FALHA no modelo"), expect.anything());
  });

  it("falha no texto livre: log visível e não lança", async () => {
    prisma.conversaWhatsapp.findFirst.mockResolvedValue({ id: "c1" });
    envio.enviarMensagemLivre.mockResolvedValue({ sucesso: false, erro: "(#131030) Recipient not in allowed list" });
    const r = await enviarAvisoEquipe(AVISO, env());
    expect(r[0]).toMatchObject({ sucesso: false, erro: "(#131030) Recipient not in allowed list" });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("FALHA ao enviar"), expect.anything());
  });

  it("vários números: envia para cada um, cada um com a sua janela", async () => {
    prisma.conversaWhatsapp.findFirst.mockResolvedValueOnce({ id: "c1" }).mockResolvedValueOnce(null);
    const r = await enviarAvisoEquipe(AVISO, {
      WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: `${NOVO},5511988887777`,
      WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO: "true",
    });
    expect(r.map((x) => [x.numero, x.forma])).toEqual([
      [NOVO, "livre"],
      ["5511988887777", "modelo"],
    ]);
  });

  it("sem número configurado: não envia e loga", async () => {
    expect(await enviarAvisoEquipe(AVISO, {})).toEqual([]);
    expect(envio.enviarMensagemLivre).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("erro ao consultar a janela: trata como fechada (modelo, se ligado)", async () => {
    prisma.conversaWhatsapp.findFirst.mockRejectedValue(new Error("db fora"));
    const r = await enviarAvisoEquipe(AVISO, env({ WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO: "true" }));
    expect(r[0]).toMatchObject({ forma: "modelo", sucesso: true });
  });
});

describe("falhasDeAvisoEquipe (status do webhook)", () => {
  const env = { WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO: NOVO };
  it("pega só status failed para número de aviso, com o código da Meta", () => {
    const statuses = [
      { id: "w1", status: "failed", recipient_id: NOVO, errors: [{ code: 131047, title: "Re-engagement message" }] },
      { id: "w2", status: "delivered", recipient_id: NOVO },
      { id: "w3", status: "failed", recipient_id: "5563999992508", errors: [{ code: 131026 }] },
    ];
    expect(falhasDeAvisoEquipe(statuses, env)).toEqual([
      { numero: NOVO, wamid: "w1", codigo: 131047, titulo: "Re-engagement message" },
    ]);
  });
});
