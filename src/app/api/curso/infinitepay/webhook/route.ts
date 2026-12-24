import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import { consultarPagamentoInfinitePay } from "@/lib/curso/infinitepay";
import { aposPagamentoConfirmado } from "@/lib/curso/envio";
import { configCurso } from "@/lib/curso/regras";

// POST /api/curso/infinitepay/webhook — público, chamado pela InfinitePay
// (ARCHITECTURE.md §18). O aviso não é assinado e não traz os dados do
// cliente: serve só para saber QUAL pedido conferir. O pagamento é confirmado
// em /payment_check antes de liberar qualquer coisa. Idempotente: só a
// primeira confirmação passa o aluno de AGUARDANDO para PAGO.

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

  const aluno = await prisma.alunoCurso.findUnique({ where: { pedido }, select: { id: true, status: true } });
  if (!aluno) {
    console.error("[curso webhook] pedido desconhecido", { pedido });
    return NextResponse.json({ ok: true });
  }
  if (aluno.status !== "AGUARDANDO") return NextResponse.json({ ok: true });

  const { handle } = configCurso();
  const consulta = await consultarPagamentoInfinitePay({ handle, pedido, transacaoNsu, slug });
  if (!consulta.pago) {
    // 400 faz a InfinitePay tentar de novo mais tarde.
    return NextResponse.json({ erro: "pagamento não confirmado" }, { status: 400 });
  }

  const mudou = await prisma.alunoCurso.updateMany({
    where: { id: aluno.id, status: "AGUARDANDO" },
    data: { status: "PAGO", pagoEm: new Date(), transacaoNsu },
  });
  if (mudou.count === 1) {
    console.log("[curso webhook] pagamento confirmado", { pedido });
    after(() => aposPagamentoConfirmado(aluno.id));
  }
  return NextResponse.json({ ok: true });
}
