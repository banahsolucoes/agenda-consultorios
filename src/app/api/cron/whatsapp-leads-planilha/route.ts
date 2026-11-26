import { NextRequest, NextResponse } from "next/server";
import { processarLeadsPlanilha } from "@/lib/whatsapp/leadsPlanilhaEnvio";

// GET /api/cron/whatsapp-leads-planilha — primeira mensagem (modelo
// primeiro_contato_lead) para os leads novos da planilha do ManyChat
// (ARCHITECTURE.md §10.17). Chamada a cada 2h pelo workflow
// .github/workflows/leads-planilha.yml com o header x-cron-secret, como
// /api/cron/sincronizacao (não cabe em vercel.json: Hobby = 2 crons diários,
// já ocupados). Travas: WHATSAPP_LEADS_PLANILHA_ATIVO e
// WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE.

// Até 50 envios + leitura e uma escrita na planilha: ~30s no pior caso usual.
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const segredo = req.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || segredo !== process.env.CRON_SECRET) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  }

  // processarLeadsPlanilha nunca lança; problemas vêm em `erro`/`falhas`.
  const resumo = await processarLeadsPlanilha();
  return NextResponse.json({ ok: !resumo.erro, ...resumo });
}
