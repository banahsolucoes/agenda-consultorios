import { NextRequest, NextResponse } from "next/server";
import { getUsuarioLogado } from "@/lib/auth";
import { pode } from "@/lib/permissoes";
import { registrarLog } from "@/lib/auditoria";
import { enviarLinksDia, previaLinksDia } from "@/lib/whatsapp/linksDiaEnvio";

// Enviar links do dia (ARCHITECTURE.md §10.19), botão da agenda ao lado de
// "Confirmação do dia" (mesma permissão). GET ?data=YYYY-MM-DD → prévia;
// POST { data } → envia. A lista é sempre recalculada aqui.

// ~1–2 s por envio na Meta; um dia cheio cabe com folga.
export const maxDuration = 60;

async function autorizar() {
  const usuario = await getUsuarioLogado();
  if (!usuario) return { erro: NextResponse.json({ erro: "não autenticado" }, { status: 401 }) };
  if (!pode(usuario.papel, "atenderWhatsapp")) {
    return { erro: NextResponse.json({ erro: "sem permissão" }, { status: 403 }) };
  }
  return { usuario };
}

export async function GET(req: NextRequest) {
  const { usuario, erro } = await autorizar();
  if (erro) return erro;
  const data = req.nextUrl.searchParams.get("data") ?? "";
  return NextResponse.json(await previaLinksDia(usuario.clinicaId, data));
}

export async function POST(req: NextRequest) {
  const { usuario, erro } = await autorizar();
  if (erro) return erro;
  const body = await req.json().catch(() => ({}));
  const data = typeof body?.data === "string" ? body.data : "";
  const resumo = await enviarLinksDia(usuario.clinicaId, data);
  if (resumo.enviados.length > 0 || resumo.falhas.length > 0) {
    await registrarLog(
      usuario.clinicaId,
      usuario.id,
      "LINKS_DIA",
      `Enviou os links do dia ${data}: ${resumo.enviados.length} enviado(s), ${resumo.falhas.length} falha(s), ${resumo.pulados.length} pulado(s)`
    );
  }
  return NextResponse.json(resumo);
}
