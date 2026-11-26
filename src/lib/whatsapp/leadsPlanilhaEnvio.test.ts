import { beforeEach, describe, expect, it, vi } from "vitest";

const prisma = vi.hoisted(() => ({
  canalWhatsApp: { findUnique: vi.fn() },
  conversaWhatsapp: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  mensagemWhatsapp: { create: vi.fn(), findUnique: vi.fn() },
}));
const envio = vi.hoisted(() => ({ enviarTemplateCorpo: vi.fn() }));
const sheets = vi.hoisted(() => ({
  lerLinhasLeads: vi.fn(),
  escreverColunaHSeVazia: vi.fn(),
  escreverStatusEntrega: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma }));
vi.mock("@/lib/whatsapp/enviarMensagem", () => envio);
vi.mock("@/lib/whatsapp/leadsPlanilhaSheets", async (original) => ({
  ...(await original<typeof import("./leadsPlanilhaSheets")>()),
  ...sheets,
}));

import { processarLeadsPlanilha, processarStatusLeadsPlanilha } from "./leadsPlanilhaEnvio";

const credencial = JSON.stringify({ client_email: "sa@x.iam.gserviceaccount.com", private_key: "k" });
const env = {
  WHATSAPP_LEADS_PLANILHA_ATIVO: "true",
  WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE: "false",
  GOOGLE_SERVICE_ACCOUNT_JSON: credencial,
};
const linha = (n: number, telefone: string, nome = "ana") => ({
  linha: n,
  nome,
  username: "ana.voz",
  telefone,
  origemCta: "",
  contato: "",
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.canalWhatsApp.findUnique.mockResolvedValue({
    id: "canal1",
    clinicaId: "cli1",
    phoneNumberId: "104795336055685",
    accessToken: "tok",
  });
  prisma.conversaWhatsapp.findMany.mockResolvedValue([]);
  prisma.conversaWhatsapp.findFirst.mockResolvedValue(null);
  prisma.conversaWhatsapp.create.mockResolvedValue({ id: "conv1" });
  sheets.lerLinhasLeads.mockResolvedValue([linha(2, "11987654321"), linha(3, "123"), linha(4, "11912345678")]);
  sheets.escreverColunaHSeVazia.mockImplementation(async (_c: unknown, m: unknown[]) => m.length);
  envio.enviarTemplateCorpo.mockResolvedValue({ sucesso: true, wamid: "wamid.1", waId: "551187654321" });
});

describe("processarLeadsPlanilha", () => {
  it("desligado → não lê a planilha", async () => {
    const resumo = await processarLeadsPlanilha({ GOOGLE_SERVICE_ACCOUNT_JSON: credencial });
    expect(resumo.ativo).toBe(false);
    expect(sheets.lerLinhasLeads).not.toHaveBeenCalled();
  });

  it("credencial ausente/inválida → erro sem lançar e sem expor a env", async () => {
    const resumo = await processarLeadsPlanilha({ ...env, GOOGLE_SERVICE_ACCOUNT_JSON: "{segredo" });
    expect(resumo.erro).toBe("credencial da conta de serviço ausente ou inválida");
    expect(JSON.stringify(resumo)).not.toContain("segredo");
  });

  it("envia o modelo pelo canal do consultório, grava conversa LEAD pelo wa_id e escreve ok/NÚMERO INVÁLIDO", async () => {
    const resumo = await processarLeadsPlanilha(env);
    expect(resumo).toMatchObject({ enviados: 2, interrompido: false, falhas: [] });
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledWith(
      "5511987654321",
      "primeiro_contato_lead",
      ["Ana", "voz e comunicação"],
      expect.objectContaining({ tipo: "LEAD", phoneNumberId: "104795336055685" })
    );
    expect(prisma.conversaWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        telefone: "551187654321",
        modo: "LEAD",
        canalWhatsAppId: "canal1",
        leadOrigem: "planilha",
        leadNome: "Ana",
        leadCta: "voz e comunicação",
        leadLinhaPlanilha: 2,
      }),
      select: { id: true },
    });
    expect(prisma.mensagemWhatsapp.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tipo: "primeiro_contato_lead",
        direcao: "saida",
        wamid: "wamid.1",
        texto: expect.stringMatching(/^Olá, Ana! ☀️☀️\n[\s\S]*\*voz e comunicação\*/),
      }),
    });
    const marcacoes = sheets.escreverColunaHSeVazia.mock.calls[0][1];
    expect(marcacoes).toEqual(
      expect.arrayContaining([
        { linha: 2, texto: "ok" },
        { linha: 3, texto: "NÚMERO INVÁLIDO" },
        { linha: 4, texto: "ok" },
      ])
    );
  });

  it("erro síncrono da Meta → para a execução e deixa a linha vazia (sem ok)", async () => {
    envio.enviarTemplateCorpo.mockResolvedValueOnce({ sucesso: false, erro: "Template not found" });
    const resumo = await processarLeadsPlanilha(env);
    expect(resumo).toMatchObject({ enviados: 0, interrompido: true, falhas: [{ linha: 2, erro: "Template not found" }] });
    expect(envio.enviarTemplateCorpo).toHaveBeenCalledTimes(1);
    const marcacoes = sheets.escreverColunaHSeVazia.mock.calls[0][1];
    expect(marcacoes).toEqual([{ linha: 3, texto: "NÚMERO INVÁLIDO" }]);
  });

  it("falha ao ler a planilha → erro, nada enviado", async () => {
    sheets.lerLinhasLeads.mockRejectedValue(Object.assign(new Error("The caller does not have permission"), { code: 403 }));
    const resumo = await processarLeadsPlanilha(env);
    expect(resumo.erro).toBe("falha ao ler a planilha");
    expect(envio.enviarTemplateCorpo).not.toHaveBeenCalled();
  });
});

describe("processarStatusLeadsPlanilha", () => {
  const mensagemDoModelo = {
    tipo: "primeiro_contato_lead",
    conversa: { telefone: "551187654321", leadLinhaPlanilha: 7 },
  };

  it("falha 131026 do modelo → SEM WHATSAPP na linha guardada", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue(mensagemDoModelo);
    sheets.escreverStatusEntrega.mockResolvedValue(7);
    await processarStatusLeadsPlanilha([{ id: "wamid.1", status: "failed", errors: [{ code: 131026 }] }], env);
    expect(sheets.escreverStatusEntrega).toHaveBeenCalledWith(expect.anything(), 7, "551187654321", "SEM WHATSAPP");
  });

  it("outra falha → FALHA NO ENVIO", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue(mensagemDoModelo);
    await processarStatusLeadsPlanilha([{ id: "wamid.1", status: "failed", errors: [{ code: 131049 }] }], env);
    expect(sheets.escreverStatusEntrega).toHaveBeenCalledWith(expect.anything(), 7, "551187654321", "FALHA NO ENVIO");
  });

  it("status de sucesso ou mensagem que não é do modelo → nada", async () => {
    await processarStatusLeadsPlanilha([{ id: "wamid.1", status: "delivered" }], env);
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue({ ...mensagemDoModelo, tipo: "livre" });
    await processarStatusLeadsPlanilha([{ id: "wamid.2", status: "failed" }], env);
    expect(sheets.escreverStatusEntrega).not.toHaveBeenCalled();
  });

  it("erro do Google não lança", async () => {
    prisma.mensagemWhatsapp.findUnique.mockResolvedValue(mensagemDoModelo);
    sheets.escreverStatusEntrega.mockRejectedValue(new Error("quota"));
    await expect(
      processarStatusLeadsPlanilha([{ id: "wamid.1", status: "failed" }], env)
    ).resolves.toBeUndefined();
  });
});
