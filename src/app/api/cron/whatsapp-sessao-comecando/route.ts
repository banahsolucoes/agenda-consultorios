import { NextRequest, NextResponse } from "next/server";
import { processarSessaoComecando } from "@/lib/whatsapp/sessaoComecandoEnvio";

// GET /api/cron/whatsapp-sessao-comecando — aviso "sessão começando" 2 min
// antes da sessão online confirmada, pelo número do consultório (ARCHITECTURE.md
// §10.25). Trava WHATSAPP_SESSAO_COMECANDO_ATIVO (desligada se ausente).
// Chamada a cada 1 minuto pelo cron-job.org com o header x-cron-secret (fora
// do vercel.json: o Hobby só permite 2 crons diários).
export async function GET(req: NextRequest) {
  const segredo = req.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || segredo !== process.env.CRON_SECRET) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await processarSessaoComecando(new Date())) });
  } catch (erro) {
    // Só lança em falha de banco fora do laço (canal ou candidatos). 200 para
    // o agendador não marcar falha; o erro fica no log da Vercel.
    console.error("[sessao comecando] falha no cron:", erro instanceof Error ? erro.message : "erro desconhecido");
    return NextResponse.json({ ok: false, erro: "falha ao processar avisos de sessão começando" });
  }
}
