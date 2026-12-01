import { NextRequest, NextResponse } from "next/server";
import { getUsuarioLogado } from "@/lib/auth";
import { pode } from "@/lib/permissoes";
import { registrarLog } from "@/lib/auditoria";
import {
  enviarConfirmacaoIndividual,
  estadoConfirmacaoIndividualSessao,
} from "@/lib/whatsapp/confirmacaoIndividualEnvio";

// Confirmação individual (ARCHITECTURE.md §10.18), 1º botão do cartão da
// agenda. GET → estado para o popup; POST { reenviar } → envia pela janela de
// 24h do canal do consultório. Tudo é recalculado aqui.

async function autorizar() {
  const usuario = await getUsuarioLogado();
  if (!usuario) return { erro: NextResponse.json({ erro: "não autenticado" }, { status: 401 }) };
  if (!pode(usuario.papel, "atenderWhatsapp")) {
    return { erro: NextResponse.json({ erro: "sem permissão" }, { status: 403 }) };
  }
  return { usuario };
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { usuario, erro } = await autorizar();
  if (erro) return erro;
  const { id } = await ctx.params;
  const estado = await estadoConfirmacaoIndividualSessao(usuario.clinicaId, id);
  if (!estado.encontrada) return NextResponse.json({ erro: "sessão não encontrada" }, { status: 404 });
  return NextResponse.json(estado);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { usuario, erro } = await autorizar();
  if (erro) return erro;
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const resultado = await enviarConfirmacaoIndividual(usuario.clinicaId, id, { reenviar: body?.reenviar === true });
  if (resultado.ok) {
    await registrarLog(
      usuario.clinicaId,
      usuario.id,
      "CONFIRMACAO_INDIVIDUAL",
      `Enviou a confirmação da sessão ${id} para ${resultado.nome}${body?.reenviar === true ? " (reenvio)" : ""}`
    );
  }
  return NextResponse.json(resultado);
}
