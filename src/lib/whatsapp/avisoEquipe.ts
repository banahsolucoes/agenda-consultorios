import { prisma } from "@/lib/prisma";
import { enviarMensagemLivre, enviarTemplateCorpo } from "@/lib/whatsapp/enviarMensagem";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";

// Aviso à equipe (passagem para humano, confirmação do dia, reagendamento,
// link do Meet, Google caiu). ARCHITECTURE.md §10.20.
//
// Sai sempre pelo número da AGENDA (envs WHATSAPP_PHONE_NUMBER_ID/TOKEN) para
// cada número de WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO (lista separada por
// vírgula). Texto livre só é entregue se o número escreveu para o número da
// agenda nas últimas 24h; fora disso a Meta aceita o envio (HTTP 200) e depois
// manda status "failed" com erro 131047 pelo webhook. Por isso:
// - janela aberta → texto livre (o aviso completo);
// - janela fechada + WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO=true → modelo de
//   Utilidade aviso_equipe_atendimento ({{1}} nome, {{2}} telefone, {{3}} motivo);
// - janela fechada + modelo desligado → tenta texto livre e loga em
//   console.error que provavelmente não será entregue.
// Falha de entrega assíncrona aparece no log pelo webhook (falhasDeAvisoEquipe).

export const TEMPLATE_AVISO_EQUIPE = "aviso_equipe_atendimento";
const MAX_PARAMETRO_MODELO = 300;

// Lista de números (vírgula, ponto e vírgula ou quebra de linha; o número
// em si pode ter máscara), normalizados e sem
// repetidos. Itens inválidos são ignorados com log.
export function numerosAvisoEquipe(env: Record<string, string | undefined> = process.env): string[] {
  const numeros: string[] = [];
  for (const item of (env.WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO ?? "").split(/[,;\n]+/)) {
    if (!item.trim()) continue;
    const normalizado = normalizarTelefoneE164(item);
    if (!normalizado) {
      console.error("[aviso equipe] número inválido em WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO ignorado", { item });
      continue;
    }
    if (!numeros.includes(normalizado)) numeros.push(normalizado);
  }
  return numeros;
}

export function avisoEquipeModeloAtivo(env: Record<string, string | undefined> = process.env): boolean {
  return env.WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO === "true";
}

// Formas do mesmo celular BR que a Meta pode usar no "from": com e sem o nono
// dígito (55 + DDD + 9XXXXXXXX ↔ 55 + DDD + XXXXXXXX).
export function variantesTelefone(numero: string): string[] {
  const d = numero.replace(/\D/g, "");
  const variantes = new Set([d]);
  if (d.startsWith("55") && d.length === 13 && d[4] === "9") variantes.add(d.slice(0, 4) + d.slice(5));
  if (d.startsWith("55") && d.length === 12) variantes.add(d.slice(0, 4) + "9" + d.slice(4));
  return [...variantes];
}

export function ehNumeroAvisoEquipe(telefone: string, env: Record<string, string | undefined> = process.env): boolean {
  const alvo = new Set(variantesTelefone(telefone));
  return numerosAvisoEquipe(env).some((n) => variantesTelefone(n).some((v) => alvo.has(v)));
}

// Parâmetro de modelo: a Meta recusa quebra de linha, tab e 4+ espaços
// seguidos, e parâmetro vazio.
function limparParametro(texto: string | undefined, fallback: string): string {
  const limpo = (texto ?? "").replace(/\s+/g, " ").trim();
  if (!limpo) return fallback;
  const chars = Array.from(limpo);
  return chars.length <= MAX_PARAMETRO_MODELO ? limpo : `${chars.slice(0, MAX_PARAMETRO_MODELO - 1).join("")}…`;
}

// Os avisos são montados como "⚠️ Título\nNome: …\nTelefone: …\n<outras linhas>"
// (todos os chamadores seguem esse formato). Daqui saem as 3 variáveis do
// modelo: nome, telefone e motivo (título + demais linhas, numa linha só).
export function parametrosModeloAviso(texto: string): [string, string, string] {
  const linhas = texto.split("\n").map((l) => l.trim()).filter(Boolean);
  let nome: string | undefined;
  let telefone: string | undefined;
  const resto: string[] = [];
  for (const linha of linhas) {
    const m = /^(nome|paciente|cl[ií]nica|telefone)\s*:\s*(.*)$/i.exec(linha);
    if (m && /^telefone$/i.test(m[1]) && telefone === undefined) telefone = m[2];
    else if (m && nome === undefined && !/^telefone$/i.test(m[1])) nome = m[2];
    else resto.push(linha.replace(/^⚠️\s*/, ""));
  }
  return [
    limparParametro(nome, "não informado"),
    limparParametro(telefone, "não informado"),
    limparParametro(resto.join(" | "), "ver o inbox"),
  ];
}

export type FormaEnvioAviso = "livre" | "modelo" | "livre_janela_fechada";

export function decidirFormaEnvioAviso(p: { janelaAberta: boolean; modeloAtivo: boolean }): FormaEnvioAviso {
  if (p.janelaAberta) return "livre";
  return p.modeloAtivo ? "modelo" : "livre_janela_fechada";
}

// Janela de 24h do número de aviso com o número da AGENDA: alguma conversa
// desse telefone sem canalWhatsAppId (número da agenda, modo AGENDA ou LEAD de
// teste) com janelaAbertaAte no futuro. janelaAbertaAte é renovada a cada
// mensagem recebida (gravarMensagensEntrada no webhook).
export async function janelaAbertaComAgenda(numero: string, agora = new Date()): Promise<boolean> {
  const conversa = await prisma.conversaWhatsapp.findFirst({
    where: {
      telefone: { in: variantesTelefone(numero) },
      canalWhatsAppId: null,
      janelaAbertaAte: { gt: agora },
    },
    select: { id: true },
  });
  return conversa !== null;
}

export interface ResultadoAvisoEquipe {
  numero: string;
  forma: FormaEnvioAviso;
  sucesso: boolean;
  erro?: string;
}

// Envia o aviso para todos os números configurados. Nunca lança.
export async function enviarAvisoEquipe(
  texto: string,
  env: Record<string, string | undefined> = process.env
): Promise<ResultadoAvisoEquipe[]> {
  const numeros = numerosAvisoEquipe(env);
  if (numeros.length === 0) {
    console.error("[aviso equipe] WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO não configurado: aviso NÃO enviado", {
      aviso: texto.split("\n")[0],
    });
    return [];
  }

  const modeloAtivo = avisoEquipeModeloAtivo(env);
  const resultados: ResultadoAvisoEquipe[] = [];
  for (const numero of numeros) {
    try {
      let janelaAberta = false;
      try {
        janelaAberta = await janelaAbertaComAgenda(numero);
      } catch (erro) {
        // Sem saber a janela, o modelo (se ligado) é o caminho seguro.
        console.error("[aviso equipe] falha ao consultar a janela de 24h", { numero, erro: mensagemDeErro(erro) });
      }
      const forma = decidirFormaEnvioAviso({ janelaAberta, modeloAtivo });

      if (forma === "modelo") {
        const r = await enviarTemplateCorpo(numero, TEMPLATE_AVISO_EQUIPE, parametrosModeloAviso(texto));
        if (r.sucesso) {
          resultados.push({ numero, forma, sucesso: true });
          continue;
        }
        console.error("[aviso equipe] FALHA no modelo, tentando texto livre", { numero, erro: r.erro });
      } else if (forma === "livre_janela_fechada") {
        console.error(
          "[aviso equipe] janela de 24h FECHADA com o número da agenda e modelo desligado " +
            "(WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO): o texto livre provavelmente NÃO será entregue (erro 131047)",
          { numero, aviso: texto.split("\n")[0] }
        );
      }

      const r = await enviarMensagemLivre(numero, texto);
      if (!r.sucesso) {
        console.error("[aviso equipe] FALHA ao enviar o aviso à equipe", { numero, forma, erro: r.erro });
      }
      resultados.push({ numero, forma, sucesso: r.sucesso, erro: r.erro });
    } catch (erro) {
      console.error("[aviso equipe] FALHA inesperada", { numero, erro: mensagemDeErro(erro) });
      resultados.push({ numero, forma: "livre", sucesso: false, erro: mensagemDeErro(erro) });
    }
  }
  return resultados;
}

// Webhook (value.statuses do número da agenda): status "failed" cujo
// destinatário é um número de aviso. Devolve o que logar.
export function falhasDeAvisoEquipe(
  statuses: unknown[],
  env: Record<string, string | undefined> = process.env
): { numero: string; wamid?: string; codigo?: number; titulo?: string }[] {
  const falhas = [];
  for (const bruto of statuses) {
    const s = bruto as { id?: string; status?: string; recipient_id?: string; errors?: { code?: number; title?: string }[] };
    if (s?.status !== "failed" || !s.recipient_id || !ehNumeroAvisoEquipe(s.recipient_id, env)) continue;
    falhas.push({ numero: s.recipient_id, wamid: s.id, codigo: s.errors?.[0]?.code, titulo: s.errors?.[0]?.title });
  }
  return falhas;
}

function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : "erro desconhecido";
}
