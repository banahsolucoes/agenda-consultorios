import { NextRequest, NextResponse } from "next/server";
import { getUsuarioLogado } from "@/lib/auth";
import { pode } from "@/lib/permissoes";
import { lerParametrosFerias, type PreviaFerias } from "@/lib/feriasColetivas";
import {
  ErroFerias,
  aplicarFerias,
  calcularPreviaFerias,
  carregarUltimoLoteFerias,
} from "@/lib/feriasColetivasServidor";

// Férias coletivas (ARCHITECTURE.md §17) — só ADMIN (feriasColetivas).
//
// GET /api/agenda/ferias-coletivas?aPartirDe=YYYY-MM-DD&semanas=N&mentoria=1
//   Prévia, sem gravar nada, + o último lote (para o desfazer). Sem
//   aPartirDe, devolve só o último lote.
// POST /api/agenda/ferias-coletivas { aPartirDe, semanas, incluirMentoria, totalPrevia }
//   Aplica. O servidor recalcula o recorte; total diferente do da prévia → 409.

async function exigirAdmin() {
  const usuario = await getUsuarioLogado();
  if (!usuario) return { resposta: NextResponse.json({ erro: "não autenticado" }, { status: 401 }) };
  if (!pode(usuario.papel, "feriasColetivas")) {
    return { resposta: NextResponse.json({ erro: "Só o administrador pode aplicar férias coletivas." }, { status: 403 }) };
  }
  return { usuario };
}

export async function GET(req: NextRequest) {
  const { usuario, resposta } = await exigirAdmin();
  if (!usuario) return resposta;

  const agora = new Date();
  const ultimoLote = await carregarUltimoLoteFerias(usuario.clinicaId, agora);
  const sp = req.nextUrl.searchParams;
  if (!sp.get("aPartirDe")) return NextResponse.json({ previa: null, ultimoLote });

  const leitura = lerParametrosFerias(
    { aPartirDe: sp.get("aPartirDe"), semanas: sp.get("semanas"), incluirMentoria: sp.get("mentoria") },
    agora
  );
  if (!leitura.ok) return NextResponse.json({ erro: leitura.erro, ultimoLote }, { status: 400 });

  // Os movimentos (instantes) só servem ao aplicar — não vão para a tela.
  const previa: Partial<PreviaFerias> = await calcularPreviaFerias(usuario.clinicaId, leitura.params);
  delete previa.movimentos;
  return NextResponse.json({ previa, ultimoLote });
}

export async function POST(req: NextRequest) {
  const { usuario, resposta } = await exigirAdmin();
  if (!usuario) return resposta;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return NextResponse.json({ erro: "corpo inválido" }, { status: 400 });
  const leitura = lerParametrosFerias(body, new Date());
  if (!leitura.ok) return NextResponse.json({ erro: leitura.erro }, { status: 400 });
  const totalEsperado = Number(body.totalPrevia);
  if (!Number.isInteger(totalEsperado) || totalEsperado < 1) {
    return NextResponse.json({ erro: "Veja a prévia antes de aplicar." }, { status: 400 });
  }

  try {
    const resultado = await aplicarFerias({
      clinicaId: usuario.clinicaId,
      usuarioId: usuario.id,
      params: leitura.params,
      totalEsperado,
    });
    return NextResponse.json(resultado);
  } catch (err) {
    if (err instanceof ErroFerias) {
      return NextResponse.json({ erro: err.message, detalhes: err.detalhes }, { status: err.status });
    }
    throw err;
  }
}
