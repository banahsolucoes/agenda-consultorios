import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import { aposPagamentoConfirmado } from "@/lib/curso/envio";
import { confirmarPagamento } from "@/lib/curso/pagamento";
import { cabecalhosCors, configCurso } from "@/lib/curso/regras";
import { checkRateLimiteLocal } from "@/lib/rateLimit";

// GET /api/curso/pedido?order_nsu=…&transaction_nsu=…&slug=… — público, chamado
// pela página de obrigado do site (ARCHITECTURE.md §18) com os parâmetros que
// a InfinitePay põe na URL de retorno. Confere o pagamento (se o webhook ainda
// não chegou, confirma por aqui) e diz se a página pode disparar o evento
// Purchase do pixel, com o valor. Não devolve dados do aluno.

export const maxDuration = 30;

export async function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: cabecalhosCors(req.headers.get("origin"), configCurso().origensPermitidas) });
}

export async function GET(req: NextRequest) {
  const cors = cabecalhosCors(req.headers.get("origin"), configCurso().origensPermitidas);
  const responder = (corpo: Record<string, unknown>, status = 200) => NextResponse.json(corpo, { status, headers: cors });

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "desconhecido";
  if (!checkRateLimiteLocal(`curso-pedido:${ip}`, 20, 60_000)) return responder({ pago: false }, 429);

  const q = req.nextUrl.searchParams;
  const pedido = q.get("order_nsu")?.trim().slice(0, 40) ?? "";
  if (!/^VE-[0-9a-f]{6,32}$/.test(pedido)) return responder({ pago: false });

  const r = await confirmarPagamento({
    pedido,
    transacaoNsu: q.get("transaction_nsu")?.trim().slice(0, 80) || null,
    slug: q.get("slug")?.trim().slice(0, 80) || null,
    formaPagamento: q.get("capture_method")?.trim().slice(0, 20) || null,
  });
  if (r.situacao === "desconhecido" || r.situacao === "nao_pago" || r.situacao === "cancelado") return responder({ pago: false });
  if (r.situacao === "confirmado") {
    console.log("[curso pedido] pagamento confirmado pela página de obrigado", { pedido });
    after(() => aposPagamentoConfirmado(r.alunoId));
  }
  const aluno = await prisma.alunoCurso.findUnique({ where: { id: r.alunoId }, select: { valorCentavos: true } });
  return responder({ pago: true, pedido, valor: (aluno?.valorCentavos ?? 0) / 100, moeda: "BRL" });
}
