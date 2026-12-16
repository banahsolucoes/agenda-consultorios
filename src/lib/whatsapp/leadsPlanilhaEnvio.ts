import { prisma } from "@/lib/prisma";
import { canalDeEnvioDaConversa, parseNumerosTeste } from "@/lib/whatsapp/canal";
import { enviarTemplateCorpo } from "@/lib/whatsapp/enviarMensagem";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import {
  ORIGEM_LEAD_PLANILHA,
  STATUS_OK,
  TEMPLATE_PRIMEIRO_CONTATO_LEAD,
  TEMPLATE_PRIMEIRO_CONTATO_LEAD_V2,
  modeloPrimeiroContatoLeadV2Ativo,
  TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD,
  chaveTelefone,
  flagsLeadsPlanilha,
  planejarLeads,
  textoColunaParaStatus,
  textoHistoricoPrimeiroContato,
  type EnvioPlanejado,
} from "@/lib/whatsapp/leadsPlanilha";
import {
  descreverErroGoogle,
  escreverColunaHSeVazia,
  escreverStatusEntrega,
  lerCredencialContaServico,
  lerLinhasLeads,
} from "@/lib/whatsapp/leadsPlanilhaSheets";

// Orquestração da primeira mensagem para leads da planilha (ARCHITECTURE.md
// §10.17), chamada pelo cron GET /api/cron/whatsapp-leads-planilha. Nunca
// lança: problemas vão para `erro`/`falhas` no resumo.

export interface ResumoLeadsPlanilha {
  ativo: boolean;
  somenteTeste: boolean;
  linhasLidas: number;
  enviados: number;
  marcadas: Record<string, number>; // texto da coluna H → quantidade planejada
  escritasNaPlanilha: number;
  pulados: Record<string, number>; // motivo → quantidade (linhas intocadas)
  falhas: { linha: number; erro: string }[];
  interrompido: boolean; // parou no primeiro erro de envio
  erro?: string;
}

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}

function contar<T>(itens: T[], chave: (i: T) => string): Record<string, number> {
  const r: Record<string, number> = {};
  for (const i of itens) r[chave(i)] = (r[chave(i)] ?? 0) + 1;
  return r;
}

export async function processarLeadsPlanilha(
  env: Record<string, string | undefined> = process.env
): Promise<ResumoLeadsPlanilha> {
  const { ativo, somenteTeste } = flagsLeadsPlanilha(env);
  const v2 = modeloPrimeiroContatoLeadV2Ativo(env);
  const resumo: ResumoLeadsPlanilha = {
    ativo,
    somenteTeste,
    linhasLidas: 0,
    enviados: 0,
    marcadas: {},
    escritasNaPlanilha: 0,
    pulados: {},
    falhas: [],
    interrompido: false,
  };
  if (!ativo) return resumo;

  const cred = lerCredencialContaServico(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  if (!cred) {
    console.error("[leads planilha] GOOGLE_SERVICE_ACCOUNT_JSON ausente ou inválida");
    return { ...resumo, erro: "credencial da conta de serviço ausente ou inválida" };
  }

  try {
    const registro = await prisma.canalWhatsApp.findUnique({
      where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
      select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
    });
    if (!registro) {
      console.error("[leads planilha] CanalWhatsApp do consultório não encontrado");
      return { ...resumo, erro: "canal do consultório não encontrado" };
    }
    const canal = canalDeEnvioDaConversa(registro);

    let linhas;
    try {
      linhas = await lerLinhasLeads(cred);
    } catch (erro) {
      console.error("[leads planilha] falha ao ler a planilha:", descreverErroGoogle(erro));
      return { ...resumo, erro: "falha ao ler a planilha" };
    }
    resumo.linhasLidas = linhas.length;

    const enviadosNoBanco = await carregarEnviadosNoBanco(registro.clinicaId, registro.id);
    const plano = planejarLeads({
      linhas,
      enviadosNoBanco,
      somenteTeste,
      numerosTeste: parseNumerosTeste(env.WHATSAPP_LEAD_TESTE_NUMEROS),
    });
    resumo.pulados = contar(plano.pulados, (p) => p.motivo);

    const marcacoes = [...plano.marcacoes];
    for (const envio of plano.envios) {
      let resultado;
      try {
        resultado = await enviarTemplateCorpo(
          envio.telefone,
          v2 ? TEMPLATE_PRIMEIRO_CONTATO_LEAD_V2 : TEMPLATE_PRIMEIRO_CONTATO_LEAD,
          [envio.nome, envio.cta],
          canal
        );
      } catch (erro) {
        resultado = { sucesso: false, erro: mensagemDeErro(erro) };
      }
      if (!resultado.sucesso) {
        // Erro síncrono da Meta costuma ser geral (token, modelo não aprovado,
        // limite de envio): para a execução e deixa a linha vazia para a
        // próxima. O erro já foi logado por postarMensagem, sem token.
        resumo.falhas.push({ linha: envio.linha, erro: resultado.erro ?? "falha no envio" });
        resumo.interrompido = true;
        break;
      }
      resumo.enviados++;
      marcacoes.push({ linha: envio.linha, texto: STATUS_OK });
      try {
        await gravarEnvio(registro.clinicaId, registro.id, envio, resultado.wamid ?? null, resultado.waId, v2);
      } catch (erro) {
        console.error("[leads planilha] enviado, mas falhou ao gravar no histórico", {
          linha: envio.linha,
          wamid: resultado.wamid,
          erro: mensagemDeErro(erro),
        });
      }
    }

    resumo.marcadas = contar(marcacoes, (m) => m.texto);
    try {
      resumo.escritasNaPlanilha = await escreverColunaHSeVazia(cred, marcacoes);
    } catch (erro) {
      // Os envios já estão no banco: a próxima execução reescreve "ok"
      // (planejarLeads, enviadosNoBanco) e recalcula inválidos/duplicados.
      console.error("[leads planilha] falha ao escrever na planilha:", descreverErroGoogle(erro));
      resumo.erro = "falha ao escrever na planilha";
    }
    return resumo;
  } catch (erro) {
    console.error("[leads planilha] falha na execução:", mensagemDeErro(erro));
    return { ...resumo, erro: "falha na execução" };
  }
}

// Conversas LEAD do canal que já receberam o modelo: chave do telefone → linha.
async function carregarEnviadosNoBanco(clinicaId: string, canalWhatsAppId: string): Promise<Map<string, number>> {
  const conversas = await prisma.conversaWhatsapp.findMany({
    where: { clinicaId, canalWhatsAppId, modo: "LEAD", leadOrigem: ORIGEM_LEAD_PLANILHA },
    select: { telefone: true, leadLinhaPlanilha: true },
  });
  const mapa = new Map<string, number>();
  for (const c of conversas) mapa.set(chaveTelefone(c.telefone), c.leadLinhaPlanilha ?? 0);
  return mapa;
}

// Conversa LEAD do canal do consultório, pelo wa_id que a Meta devolveu (é o
// "from" das respostas do lead, então o webhook cai nesta mesma conversa).
async function gravarEnvio(
  clinicaId: string,
  canalWhatsAppId: string,
  envio: EnvioPlanejado,
  wamid: string | null,
  waId: string | undefined,
  v2: boolean
) {
  const agora = new Date();
  const chave = { clinicaId, telefone: waId || envio.telefone, modo: "LEAD", canalWhatsAppId };
  const dadosLead = {
    leadOrigem: ORIGEM_LEAD_PLANILHA,
    leadNome: envio.nome,
    leadCta: envio.cta,
    leadLinhaPlanilha: envio.linha,
    ultimaMensagemEm: agora,
  };
  let conversa = await prisma.conversaWhatsapp.findFirst({ where: chave, select: { id: true } });
  if (!conversa) {
    conversa = await prisma.conversaWhatsapp.create({
      data: { ...chave, ...dadosLead, janelaAbertaAte: null }, // janela só abre quando o lead responder
      select: { id: true },
    });
  } else {
    await prisma.conversaWhatsapp.update({ where: { id: conversa.id }, data: dadosLead });
  }
  await prisma.mensagemWhatsapp.create({
    data: {
      conversaId: conversa.id,
      direcao: "saida",
      texto: textoHistoricoPrimeiroContato(envio.nome, envio.cta, v2),
      tipo: TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD,
      respondidaPorIa: false,
      wamid,
    },
  });
}

// Webhook (campo messages, value.statuses) do canal do consultório: falha de
// entrega do modelo → "SEM WHATSAPP" (131026) ou "FALHA NO ENVIO" na linha da
// planilha. Outros status e mensagens que não são deste modelo são ignorados.
// Nunca lança.
export async function processarStatusLeadsPlanilha(
  statuses: unknown[],
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  for (const bruto of statuses) {
    const status = bruto as { id?: string; status?: string; recipient_id?: string; errors?: { code?: number; title?: string }[] };
    const texto = textoColunaParaStatus(status);
    if (!texto || !status.id) continue;
    try {
      const mensagem = await prisma.mensagemWhatsapp.findUnique({
        where: { wamid: status.id },
        select: { tipo: true, conversa: { select: { telefone: true, leadLinhaPlanilha: true } } },
      });
      if (mensagem?.tipo !== TIPO_MENSAGEM_PRIMEIRO_CONTATO_LEAD || !mensagem.conversa.leadLinhaPlanilha) continue;

      const erros = (status.errors ?? []).map((e) => `${e.code} ${e.title ?? ""}`.trim());
      console.error("[leads planilha] falha de entrega do modelo", {
        wamid: status.id,
        linha: mensagem.conversa.leadLinhaPlanilha,
        erros,
        texto,
      });

      const cred = lerCredencialContaServico(env.GOOGLE_SERVICE_ACCOUNT_JSON);
      if (!cred) {
        console.error("[leads planilha] GOOGLE_SERVICE_ACCOUNT_JSON ausente ou inválida");
        continue;
      }
      const linha = await escreverStatusEntrega(
        cred,
        mensagem.conversa.leadLinhaPlanilha,
        mensagem.conversa.telefone,
        texto
      );
      if (linha === null) {
        console.error("[leads planilha] linha do status não encontrada na planilha", { wamid: status.id });
      }
    } catch (erro) {
      const e = erro as { response?: unknown };
      console.error(
        "[leads planilha] falha ao registrar status de entrega",
        e?.response ? descreverErroGoogle(erro) : mensagemDeErro(erro)
      );
    }
  }
}
