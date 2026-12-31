import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkRateLimiteLocal } from "@/lib/rateLimit";
import { criarLinkInfinitePay } from "@/lib/curso/infinitepay";
import { registrarVendaNaPlanilha } from "@/lib/curso/planilhaVendas";
import {
  DESCRICAO_PRODUTO,
  cabecalhosCors,
  configCurso,
  cursoAtivo,
  novoPedido,
  validarDadosCompra,
} from "@/lib/curso/regras";

// POST /api/curso/checkout — público, chamado pelo formulário do site
// (pamelarachid.com.br, ARCHITECTURE.md §18). Recebe nome, e-mail e WhatsApp,
// grava o aluno em AGUARDANDO e devolve a URL do checkout da InfinitePay, que
// abre com os dados preenchidos. CORS só para as origens do site.

function urlBase(req: NextRequest): string {
  return process.env.CURSO_URL_BASE?.trim() || req.nextUrl.origin;
}

export async function OPTIONS(req: NextRequest) {
  const cors = cabecalhosCors(req.headers.get("origin"), configCurso().origensPermitidas);
  return new NextResponse(null, { status: 204, headers: cors });
}

export async function POST(req: NextRequest) {
  const config = configCurso();
  const cors = cabecalhosCors(req.headers.get("origin"), config.origensPermitidas);
  const responder = (corpo: Record<string, unknown>, status = 200) => NextResponse.json(corpo, { status, headers: cors });

  if (!cursoAtivo()) return responder({ ok: false, erro: "Vendas pausadas no momento." }, 503);

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "desconhecido";
  if (!checkRateLimiteLocal(`curso-checkout:${ip}`, 10, 60_000)) {
    return responder({ ok: false, erro: "Muitas tentativas. Aguarde um minuto." }, 429);
  }

  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch {
    return responder({ ok: false, erro: "Dados inválidos." }, 400);
  }
  const v = validarDadosCompra(corpo);
  if (!v.ok) return responder({ ok: false, erro: v.erro }, 400);

  const pedido = novoPedido(randomBytes(6).toString("hex"));
  const link = await criarLinkInfinitePay({
    handle: config.handle,
    pedido,
    descricao: DESCRICAO_PRODUTO,
    precoCentavos: config.precoCentavos,
    webhookUrl: `${urlBase(req)}/api/curso/infinitepay/webhook`,
    redirectUrl: config.urlObrigado,
    cliente: v.dados,
    apiKey: process.env.INFINITEPAY_API_KEY?.trim() || null,
  });
  if (!link.ok) return responder({ ok: false, erro: "Não conseguimos abrir o pagamento. Tente de novo." }, 502);

  const aluno = await prisma.alunoCurso.create({
    data: { ...v.dados, origem: v.dados.origem || null, pedido, linkCheckout: link.url, valorCentavos: config.precoCentavos },
  });
  // Entra na planilha já como "Abandonou o checkout"; vira "Paga" no pagamento.
  after(() => registrarVendaNaPlanilha(aluno));
  return responder({ ok: true, url: link.url, pedido, valor: config.precoCentavos / 100 });
}
