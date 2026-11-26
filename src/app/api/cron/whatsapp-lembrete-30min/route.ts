import { NextRequest, NextResponse } from "next/server";
import { processarLembretes30min } from "@/lib/whatsapp/lembrete30minEnvio";

// GET /api/cron/whatsapp-lembrete-30min — aviso de 30 minutos antes da sessão
// pelo número do consultório (ARCHITECTURE.md §10.16). Não está em
// vercel.json (o Hobby só permite 2 crons diários, já ocupados): é chamada a
// cada 10 min pelo mesmo workflow do GitHub Actions da fila de sincronização
// (.github/workflows/sincronizacao.yml), com o header x-cron-secret, como
// /api/cron/sincronizacao. Travas: WHATSAPP_LEMBRETE_30MIN_ATIVO e
// WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE.
export async function GET(req: NextRequest) {
  const segredo = req.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || segredo !== process.env.CRON_SECRET) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  }

  try {
    const resumo = await processarLembretes30min();
    return NextResponse.json({ ok: true, ...resumo });
  } catch (erro) {
    // processarLembretes30min só lança em falha de banco fora do laço (busca
    // do canal ou dos candidatos). Responde 200 para não marcar o workflow
    // como falho por causa do aviso; o log fica na Vercel.
    console.error("[lembrete 30min] falha no cron:", erro instanceof Error ? erro.message : "erro desconhecido");
    return NextResponse.json({ ok: false, erro: "falha ao processar lembretes de 30 min" });
  }
}
