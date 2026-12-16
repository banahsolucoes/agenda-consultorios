import { describe, expect, it } from "vitest";
import { parseNumerosTeste } from "./canal";
import {
  CTA_PADRAO,
  chaveTelefone,
  ctaParaModelo,
  flagsLeadsPlanilha,
  nomeParaModelo,
  parseLinhasPlanilha,
  planejarLeads,
  textoColunaParaStatus,
  TEMPLATE_PRIMEIRO_CONTATO_LEAD_V2,
  modeloPrimeiroContatoLeadV2Ativo,
  modeloPrimeiroContatoRecebido,
  textoHistoricoPrimeiroContato,
  validarTelefoneLead,
  type LinhaPlanilhaLead,
} from "./leadsPlanilha";
import { lerCredencialContaServico } from "./leadsPlanilhaSheets";

describe("validarTelefoneLead — Brasil", () => {
  it("sem código de país, 11 dígitos de celular → aceita como Brasil", () => {
    expect(validarTelefoneLead("11987654321")).toBe("5511987654321");
    expect(validarTelefoneLead("(11) 98765-4321")).toBe("5511987654321");
  });
  it("sem código de país, fixo de 10 dígitos → inválido (só celular)", () => {
    expect(validarTelefoneLead("1133334444")).toBeNull();
  });
  it("com 55 (com ou sem +) → aceita celular válido", () => {
    expect(validarTelefoneLead("5511987654321")).toBe("5511987654321");
    expect(validarTelefoneLead("+55 11 98765-4321")).toBe("5511987654321");
    expect(validarTelefoneLead(5511987654321)).toBe("5511987654321"); // célula numérica
  });
  it("com 55 mas fixo, ou celular antigo sem o nono dígito → inválido", () => {
    expect(validarTelefoneLead("551133334444")).toBeNull();
    expect(validarTelefoneLead("551187654321")).toBeNull();
  });
});

describe("validarTelefoneLead — estrangeiro e lixo", () => {
  it("celular de outro país com código → aceita", () => {
    expect(validarTelefoneLead("+351 912 345 678")).toBe("351912345678"); // Portugal
    expect(validarTelefoneLead("351912345678")).toBe("351912345678");
  });
  it("fixo de outro país → inválido", () => {
    expect(validarTelefoneLead("+351 212 345 678")).toBeNull();
  });
  it("vazio, curto ou sem dígitos → inválido", () => {
    for (const v of ["", "   ", "abc", "12345", null, undefined, "+999123456789"]) {
      expect(validarTelefoneLead(v)).toBeNull();
    }
  });
});

describe("fallbacks de nome e CTA", () => {
  it("{{1}}: primeiro nome capitalizado", () => {
    expect(nomeParaModelo("maria clara souza", "mc")).toBe("Maria");
    expect(nomeParaModelo("  JOÃO  ", "")).toBe("João");
    expect(nomeParaModelo("édna", "")).toBe("Édna");
  });
  it("{{1}}: sem nome, @ + Username (sem @ duplicado); sem os dois, null", () => {
    expect(nomeParaModelo("", "maria.voz")).toBe("@maria.voz");
    expect(nomeParaModelo("  ", "@maria.voz")).toBe("@maria.voz");
    expect(nomeParaModelo("", "  ")).toBeNull();
  });
  it("{{2}}: Origem_Cta; vazio, voz e comunicação", () => {
    expect(ctaParaModelo(" VOZ ")).toBe("VOZ");
    expect(ctaParaModelo("")).toBe(CTA_PADRAO);
    expect(CTA_PADRAO).toBe("voz e comunicação");
  });
});

const linha = (n: number, telefone: string, over: Partial<LinhaPlanilhaLead> = {}): LinhaPlanilhaLead => ({
  linha: n,
  nome: "ana",
  username: "ana.voz",
  telefone,
  origemCta: "VOZ",
  contato: "",
  ...over,
});
const semTeste = { enviadosNoBanco: new Map<string, number>(), somenteTeste: false, numerosTeste: new Set<string>() };

describe("planejarLeads", () => {
  it("só linhas com Contato Realizado vazio; inválido vira NÚMERO INVÁLIDO", () => {
    const plano = planejarLeads({
      ...semTeste,
      linhas: [linha(2, "11987654321", { contato: "ok" }), linha(3, "123"), linha(4, "11912345678")],
    });
    expect(plano.marcacoes).toEqual([{ linha: 3, texto: "NÚMERO INVÁLIDO" }]);
    expect(plano.envios).toEqual([{ linha: 4, telefone: "5511912345678", nome: "Ana", cta: "VOZ" }]);
  });

  it("duplicado entre pendentes: envia a primeira, DUPLICADO nas demais", () => {
    const plano = planejarLeads({
      ...semTeste,
      linhas: [linha(2, "11987654321"), linha(3, "+55 (11) 98765-4321"), linha(4, "5511987654321")],
    });
    expect(plano.envios.map((e) => e.linha)).toEqual([2]);
    expect(plano.marcacoes).toEqual([
      { linha: 3, texto: "DUPLICADO" },
      { linha: 4, texto: "DUPLICADO" },
    ]);
  });

  it("já contatado antes (na planilha ou no banco) → DUPLICADO", () => {
    const plano = planejarLeads({
      ...semTeste,
      enviadosNoBanco: new Map([[chaveTelefone("5511912345678"), 10]]),
      linhas: [
        linha(2, "11987654321", { contato: "SEM WHATSAPP" }),
        linha(3, "11987654321"),
        linha(4, "11912345678"),
      ],
    });
    expect(plano.envios).toEqual([]);
    expect(plano.marcacoes).toEqual([
      { linha: 3, texto: "DUPLICADO" },
      { linha: 4, texto: "DUPLICADO" },
    ]);
  });

  it("NÚMERO INVÁLIDO/DUPLICADO antigos não contam como contato", () => {
    const plano = planejarLeads({
      ...semTeste,
      linhas: [linha(2, "11987654321", { contato: "DUPLICADO" }), linha(3, "11987654321")],
    });
    expect(plano.envios.map((e) => e.linha)).toEqual([3]);
  });

  it("enviado no banco para a mesma linha (execução anterior caiu) → reescreve ok, não reenvia", () => {
    const plano = planejarLeads({
      ...semTeste,
      enviadosNoBanco: new Map([["551187654321", 2]]), // wa_id sem o nono dígito
      linhas: [linha(2, "11987654321"), linha(3, "11987654321")],
    });
    expect(plano.envios).toEqual([]);
    expect(plano.marcacoes).toEqual([
      { linha: 2, texto: "ok" },
      { linha: 3, texto: "DUPLICADO" },
    ]);
  });

  it("limite por execução: no máximo maxEnvios; o resto fica intocado", () => {
    const linhas = Array.from({ length: 60 }, (_, i) => linha(i + 2, `119${String(10000000 + i)}`));
    const plano = planejarLeads({ ...semTeste, linhas });
    expect(plano.envios).toHaveLength(50);
    expect(plano.pulados.filter((p) => p.motivo === "limite_execucao")).toHaveLength(10);
    expect(plano.marcacoes).toEqual([]);
    expect(planejarLeads({ ...semTeste, linhas, maxEnvios: 3 }).envios).toHaveLength(3);
  });

  it("somente teste: só números de teste; demais pendentes intocados (nem inválido)", () => {
    const plano = planejarLeads({
      ...semTeste,
      somenteTeste: true,
      numerosTeste: parseNumerosTeste("5511993944786"),
      linhas: [linha(2, "123"), linha(3, "11987654321"), linha(4, "11993944786")],
    });
    expect(plano.envios.map((e) => e.linha)).toEqual([4]);
    expect(plano.marcacoes).toEqual([]);
    expect(plano.pulados).toEqual([
      { linha: 2, motivo: "somente_teste" },
      { linha: 3, motivo: "somente_teste" },
    ]);
  });

  it("sem nome nem username → linha intocada", () => {
    const plano = planejarLeads({ ...semTeste, linhas: [linha(2, "11987654321", { nome: "", username: "" })] });
    expect(plano.envios).toEqual([]);
    expect(plano.pulados).toEqual([{ linha: 2, motivo: "sem_nome" }]);
  });
});

describe("status da Meta → coluna H", () => {
  it("131026 → SEM WHATSAPP; outra falha → FALHA NO ENVIO; não-falha → nada", () => {
    expect(textoColunaParaStatus({ status: "failed", errors: [{ code: 131026 }] })).toBe("SEM WHATSAPP");
    expect(textoColunaParaStatus({ status: "failed", errors: [{ code: "131026" }] })).toBe("SEM WHATSAPP");
    expect(textoColunaParaStatus({ status: "failed", errors: [{ code: 131049 }] })).toBe("FALHA NO ENVIO");
    expect(textoColunaParaStatus({ status: "failed", recipient_id: "5511987654321", errors: [{ code: 131049 }] })).toBe("FALHA NO ENVIO");
    expect(textoColunaParaStatus({ status: "failed" })).toBe("FALHA NO ENVIO");
    for (const status of ["sent", "delivered", "read", undefined]) {
      expect(textoColunaParaStatus({ status })).toBeNull();
    }
  });
});

describe("travas e planilha", () => {
  it("ATIVO: só \"true\" liga; SOMENTE_TESTE: ausente = true, só \"false\" libera", () => {
    expect(flagsLeadsPlanilha({})).toEqual({ ativo: false, somenteTeste: true });
    expect(flagsLeadsPlanilha({ WHATSAPP_LEADS_PLANILHA_ATIVO: "true" }).ativo).toBe(true);
    expect(flagsLeadsPlanilha({ WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE: "false" }).somenteTeste).toBe(false);
  });

  it("linhas da planilha: número da linha e colunas A, B, C, G, H", () => {
    const [l] = parseLinhasPlanilha([["ana", "ana.voz", 5511987654321, "link", "data", 100, "VOZ"]]);
    expect(l).toEqual({ linha: 2, nome: "ana", username: "ana.voz", telefone: "5511987654321", origemCta: "VOZ", contato: "" });
  });

  it("chave do telefone: celular BR com e sem nono dígito casam", () => {
    expect(chaveTelefone("5511987654321")).toBe(chaveTelefone("551187654321"));
    expect(chaveTelefone("351912345678")).toBe("351912345678");
  });

  it("credencial da conta de serviço: JSON completo; inválida → null", () => {
    const json = JSON.stringify({ client_email: "sa@proj.iam.gserviceaccount.com", private_key: "-----KEY-----\\nabc" });
    expect(lerCredencialContaServico(json)).toEqual({
      email: "sa@proj.iam.gserviceaccount.com",
      chavePrivada: "-----KEY-----\nabc",
    });
    for (const v of [undefined, "", "{nao é json", JSON.stringify({ client_email: "x" })]) {
      expect(lerCredencialContaServico(v)).toBeNull();
    }
  });

  it("credencial: conteúdo do arquivo como está (várias linhas), com CRLF e BOM", () => {
    const arquivo = JSON.stringify(
      {
        type: "service_account",
        project_id: "p",
        private_key: "-----BEGIN PRIVATE KEY-----\nAAA\nBBB\n-----END PRIVATE KEY-----\n",
        client_email: "sa@p.iam.gserviceaccount.com",
      },
      null,
      2
    );
    const esperado = {
      email: "sa@p.iam.gserviceaccount.com",
      chavePrivada: "-----BEGIN PRIVATE KEY-----\nAAA\nBBB\n-----END PRIVATE KEY-----\n",
    };
    expect(arquivo.split("\n").length).toBeGreaterThan(3);
    expect(lerCredencialContaServico(arquivo)).toEqual(esperado);
    expect(lerCredencialContaServico(`﻿${arquivo.replace(/\n/g, "\r\n")}\r\n`)).toEqual(esperado);
  });

  it("credencial: private_key com \\n literal (escape duplo) vira quebra de linha", () => {
    const arquivo = `{
  "private_key": "-----BEGIN PRIVATE KEY-----\\\\nAAA\\\\r\\\\nBBB\\\\n-----END PRIVATE KEY-----\\\\n",
  "client_email": "sa@p.iam.gserviceaccount.com"
}`;
    expect(lerCredencialContaServico(arquivo)?.chavePrivada).toBe(
      "-----BEGIN PRIVATE KEY-----\nAAA\nBBB\n-----END PRIVATE KEY-----\n"
    );
  });
});

describe("histórico do modelo", () => {
  it("grava o corpo real do primeiro_contato_lead com as variáveis", () => {
    expect(textoHistoricoPrimeiroContato("Ana", "voz e comunicação")).toBe(
      "Olá, Ana! ☀️☀️\nTudo bem com você?\n\nVocê deixou seu contato no Instagram da Fonoaudióloga Pâmela Rachid, pelo post que falava sobre *voz e comunicação*.\n\nMe chamo Daiane, sou assistente da Dra. Pâmela Rachid. Estamos aqui para te ajudar com o que precisar!\n\nQuer saber como podemos te ajudar com a sua voz?"
    );
  });
  it("variável com $ não é interpretada como padrão de substituição", () => {
    expect(textoHistoricoPrimeiroContato("@ana$&", "$1")).toContain("Olá, @ana$&!");
    expect(textoHistoricoPrimeiroContato("@ana$&", "$1")).toContain("*$1*");
  });
});

describe("números estrangeiros (§10.21)", () => {
  it("+1 e 1 sem + com código de país válido: EUA, sem prefixar 55", () => {
    expect(validarTelefoneLead("+1 (407) 308-1482")).toBe("14073081482");
    expect(validarTelefoneLead("14073081482")).toBe("14073081482");
  });

  it("celular BR antigo sem o nono dígito continua inválido (não vira outro país)", () => {
    expect(validarTelefoneLead("(47) 9912-4403")).toBeNull();
  });

  it("número dos EUA: não envia o modelo de Marketing e marca MARKETING INDISPONÍVEL EUA", () => {
    const plano = planejarLeads({ ...semTeste, linhas: [linha(2, "+1 407 308-1482"), linha(3, "11912345678")] });
    expect(plano.envios.map((e) => e.linha)).toEqual([3]);
    expect(plano.marcacoes).toEqual([{ linha: 2, texto: "MARKETING INDISPONÍVEL EUA" }]);
  });

  it("linha já marcada MARKETING INDISPONÍVEL EUA não é reenviada", () => {
    const plano = planejarLeads({ ...semTeste, linhas: [linha(2, "+1 407 308-1482", { contato: "MARKETING INDISPONÍVEL EUA" })] });
    expect(plano.envios).toEqual([]);
    expect(plano.marcacoes).toEqual([]);
  });

  it("outro país (Portugal) segue normal", () => {
    const plano = planejarLeads({ ...semTeste, linhas: [linha(2, "+351 912 345 678")] });
    expect(plano.envios.map((e) => e.telefone)).toEqual(["351912345678"]);
  });

  it("status 131049 para número dos EUA → MARKETING INDISPONÍVEL EUA", () => {
    expect(textoColunaParaStatus({ status: "failed", recipient_id: "14073081482", errors: [{ code: 131049 }] })).toBe(
      "MARKETING INDISPONÍVEL EUA"
    );
  });
});

describe("primeiro_contato_lead_v2", () => {
  it("variável desligada por padrão", () => {
    expect(modeloPrimeiroContatoLeadV2Ativo({})).toBe(false);
    expect(modeloPrimeiroContatoLeadV2Ativo({ WHATSAPP_PRIMEIRO_CONTATO_LEAD_V2_ATIVO: "true" })).toBe(true);
    expect(TEMPLATE_PRIMEIRO_CONTATO_LEAD_V2).toBe("primeiro_contato_lead_v2");
  });

  it("grava o corpo real do _v2 (sem botões) com as variáveis", () => {
    expect(textoHistoricoPrimeiroContato("Ana", "voz e comunicação", true)).toBe(
      "Olá, Ana! Tudo bem? 😊\n\nAqui é a Daiane, sou assistente da Fono Pâmela Rachid.\n\nVi que você deixou seu contato no post do Instagram dela sobre *voz e comunicação*.\n\nMe conta: quais são hoje as suas queixas ou objetivos com a sua voz? Assim consigo te direcionar da melhor forma."
    );
    expect(textoHistoricoPrimeiroContato("@ana$&", "$1", true)).toContain("Olá, @ana$&!");
    expect(textoHistoricoPrimeiroContato("@ana$&", "$1", true)).toContain("*$1*");
  });

  it("identifica pelo histórico qual modelo a conversa recebeu", () => {
    const modelo = (v2: boolean) => ({
      direcao: "saida",
      tipo: "primeiro_contato_lead",
      texto: textoHistoricoPrimeiroContato("Ana", "voz", v2),
    });
    expect(modeloPrimeiroContatoRecebido([modelo(true), { direcao: "entrada", tipo: "text", texto: "oi" }])).toBe("v2");
    expect(modeloPrimeiroContatoRecebido([modelo(false)])).toBe("v1");
    expect(modeloPrimeiroContatoRecebido([{ direcao: "entrada", tipo: "text", texto: "oi" }])).toBeNull();
    // Texto do _v2 em mensagem que não é o modelo não conta.
    expect(
      modeloPrimeiroContatoRecebido([{ direcao: "saida", tipo: "livre", texto: textoHistoricoPrimeiroContato("Ana", "voz", true) }])
    ).toBeNull();
  });
});
