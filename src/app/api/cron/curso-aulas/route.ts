import { NextRequest, NextResponse } from "next/server";
import { processarAulasCurso } from "@/lib/curso/envio";

// GET /api/cron/curso-aulas — aviso semanal das aulas 2 a 12 do Voz
// Exponencial (ARCHITECTURE.md §18). Chamada 1x/dia pelo workflow
// .github/workflows/curso-aulas.yml com x-cron-secret (vercel.json já tem os
// 2 crons do plano Hobby). Trava: CURSO_VOZ_EXP_ATIVO="false" desliga.

export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const segredo = req.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || segredo !== process.env.CRON_SECRET) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  }
  try {
    const resumo = await processarAulasCurso();
    return NextResponse.json({ ok: true, ...resumo });
  } catch (erro) {
    console.error("[curso aulas] falha no processamento", erro);
    return NextResponse.json({ ok: false, erro: "falha no processamento" }, { status: 500 });
  }
}
