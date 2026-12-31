import { NextRequest, NextResponse, after } from "next/server";
import { aposPagamentoConfirmado } from "@/lib/curso/envio";
import { confirmarPagamento } from "@/lib/curso/pagamento";

// POST /api/curso/infinitepay/webhook — público, chamado pela InfinitePay
// (ARCHITECTURE.md §18). O aviso não é assinado e não traz os dados do
// cliente: serve só para saber QUAL pedido conferir (confirmarPagamento faz o
// /payment_check). Idempotente.

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  let corpo: Record<string, unknown>;
  try {
    corpo = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ erro: "corpo inválido" }, { status: 400 });
  }

  const pedido = typeof corpo.order_nsu === "string" ? corpo.order_nsu : null;
  const transacaoNsu = corpo.transaction_nsu != null ? String(corpo.transaction_nsu) : null;
  const slug = typeof corpo.invoice_slug === "string" ? corpo.invoice_slug : null;
  if (!pedido || !transacaoNsu || !slug) {
    console.log("[curso webhook] aviso sem pedido/transação, ignorado", { pedido, temTransacao: !!transacaoNsu });
    return NextResponse.json({ ok: true });
  }

  const r = await confirmarPagamento({
    pedido,
    transacaoNsu,
    slug,
    formaPagamento: typeof corpo.capture_method === "string" ? corpo.capture_method : null,
    parcelas: typeof corpo.installments === "number" ? corpo.installments : null,
  });
  if (r.situacao === "desconhecido") {
    console.error("[curso webhook] pedido desconhecido", { pedido });
    return NextResponse.json({ ok: true });
  }
  // 400 faz a InfinitePay tentar de novo mais tarde.
  if (r.situacao === "nao_pago") return NextResponse.json({ erro: "pagamento não confirmado" }, { status: 400 });
  if (r.situacao === "confirmado") {
    console.log("[curso webhook] pagamento confirmado", { pedido });
    after(() => aposPagamentoConfirmado(r.alunoId));
  }
  return NextResponse.json({ ok: true });
}
