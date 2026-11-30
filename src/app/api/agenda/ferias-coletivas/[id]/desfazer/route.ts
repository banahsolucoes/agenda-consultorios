import { NextRequest, NextResponse } from "next/server";
import { getUsuarioLogado } from "@/lib/auth";
import { pode } from "@/lib/permissoes";
import { ErroFerias, desfazerFerias } from "@/lib/feriasColetivasServidor";

// POST /api/agenda/ferias-coletivas/[id]/desfazer — desfaz o ÚLTIMO lote de
// férias coletivas da clínica (ARCHITECTURE.md §17). Só ADMIN. Bloqueia
// (409, com a lista em `detalhes`) se alguma sessão do lote foi movida à mão
// depois ou se a data original já passou.
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const usuario = await getUsuarioLogado();
  if (!usuario) return NextResponse.json({ erro: "não autenticado" }, { status: 401 });
  if (!pode(usuario.papel, "feriasColetivas")) {
    return NextResponse.json({ erro: "Só o administrador pode desfazer férias coletivas." }, { status: 403 });
  }

  const { id } = await ctx.params;
  try {
    const resultado = await desfazerFerias({
      clinicaId: usuario.clinicaId,
      usuarioId: usuario.id,
      feriasId: id,
      agora: new Date(),
    });
    return NextResponse.json(resultado);
  } catch (err) {
    if (err instanceof ErroFerias) {
      return NextResponse.json({ erro: err.message, detalhes: err.detalhes }, { status: err.status });
    }
    throw err;
  }
}
