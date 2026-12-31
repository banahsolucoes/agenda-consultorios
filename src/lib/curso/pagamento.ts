import { prisma } from "@/lib/prisma";
import { consultarPagamentoInfinitePay } from "@/lib/curso/infinitepay";
import { configCurso } from "@/lib/curso/regras";

// Confirmação de pagamento do curso (ARCHITECTURE.md §18), usada pelo webhook
// da InfinitePay e pela página de obrigado (o que chegar primeiro). Nada é
// liberado sem o /payment_check: nem o webhook nem a URL de retorno são
// assinados. Só a primeira confirmação passa de AGUARDANDO para PAGO.

export type ResultadoConfirmacao =
  | { situacao: "desconhecido" }
  | { situacao: "ja_pago" | "nao_pago" | "cancelado"; alunoId: string }
  | { situacao: "confirmado"; alunoId: string };

export async function confirmarPagamento(p: {
  pedido: string;
  transacaoNsu: string | null;
  slug: string | null;
  formaPagamento?: string | null;
  parcelas?: number | null;
}): Promise<ResultadoConfirmacao> {
  const aluno = await prisma.alunoCurso.findUnique({ where: { pedido: p.pedido }, select: { id: true, status: true } });
  if (!aluno) return { situacao: "desconhecido" };
  if (aluno.status === "PAGO") return { situacao: "ja_pago", alunoId: aluno.id };
  if (aluno.status === "CANCELADO") return { situacao: "cancelado", alunoId: aluno.id };
  if (!p.transacaoNsu || !p.slug) return { situacao: "nao_pago", alunoId: aluno.id };

  const consulta = await consultarPagamentoInfinitePay({
    handle: configCurso().handle,
    pedido: p.pedido,
    transacaoNsu: p.transacaoNsu,
    slug: p.slug,
    apiKey: process.env.INFINITEPAY_API_KEY?.trim() || null,
  });
  if (!consulta.pago) return { situacao: "nao_pago", alunoId: aluno.id };

  const mudou = await prisma.alunoCurso.updateMany({
    where: { id: aluno.id, status: "AGUARDANDO" },
    data: {
      status: "PAGO",
      pagoEm: new Date(),
      transacaoNsu: p.transacaoNsu,
      invoiceSlug: p.slug,
      formaPagamento: consulta.formaPagamento ?? p.formaPagamento ?? null,
      parcelas: consulta.parcelas ?? p.parcelas ?? null,
      valorPagoCentavos: consulta.valorPagoCentavos,
    },
  });
  return { situacao: mudou.count === 1 ? "confirmado" : "ja_pago", alunoId: aluno.id };
}
