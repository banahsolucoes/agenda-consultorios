import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUsuarioLogado } from "@/lib/auth";
import { registrarLog } from "@/lib/auditoria";
import { LOG_ZERAR_CONVERSA_TESTE, dadosZerarConversa, podeZerarConversaTeste } from "@/lib/whatsapp/zerarTeste";

// POST /api/whatsapp/conversas/[id]/zerar-teste — "Zerar conversa de teste"
// (ARCHITECTURE.md §10.24). Só ADMIN e só para telefone de
// WHATSAPP_LEAD_TESTE_NUMEROS; qualquer outro número → 403, sempre. Não apaga
// mensagens: volta o estado para "aberta" e grava zeradoEm.
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const usuario = await getUsuarioLogado();
  if (!usuario) return NextResponse.json({ erro: "não autenticado" }, { status: 401 });

  const { id } = await ctx.params;
  const conversa = await prisma.conversaWhatsapp.findUnique({
    where: { id },
    select: { id: true, clinicaId: true, telefone: true, estado: true, modo: true, zeradoEm: true },
  });
  if (!conversa || conversa.clinicaId !== usuario.clinicaId) {
    return NextResponse.json({ erro: "conversa não encontrada" }, { status: 404 });
  }
  if (!podeZerarConversaTeste({ papel: usuario.papel, telefone: conversa.telefone, env: process.env })) {
    return NextResponse.json(
      { erro: "Só o administrador pode zerar, e só conversas de números de teste (WHATSAPP_LEAD_TESTE_NUMEROS)." },
      { status: 403 }
    );
  }

  const agora = new Date();
  await prisma.conversaWhatsapp.update({ where: { id }, data: dadosZerarConversa(agora) });
  await registrarLog(
    usuario.clinicaId,
    usuario.id,
    LOG_ZERAR_CONVERSA_TESTE,
    `Conversa de teste zerada: telefone ${conversa.telefone}, modo ${conversa.modo}, conversa ${conversa.id}, estado anterior "${conversa.estado}"${
      conversa.zeradoEm ? `, zerada antes em ${conversa.zeradoEm.toISOString()}` : ""
    }.`
  );
  return NextResponse.json({ ok: true, zeradoEm: agora.toISOString() });
}
