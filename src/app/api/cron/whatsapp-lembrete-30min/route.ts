import { NextRequest, NextResponse } from "next/server";
import { processarLembretes30min } from "@/lib/whatsapp/lembrete30minEnvio";
import { processarLinksMeet } from "@/lib/whatsapp/linkMeetAutoEnvio";

// GET /api/cron/whatsapp-lembrete-30min — pelo número do consultório:
// (1) aviso de 30 minutos antes da sessão (ARCHITECTURE.md §10.16), travas
// WHATSAPP_LEMBRETE_30MIN_ATIVO e WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE;
// (2) link do Meet automático depois do SIM da confirmação do dia (§10.18),
// trava WHATSAPP_LINK_MEET_AUTO_ATIVO. Não está em vercel.json (o Hobby só
// permite 2 crons diários, já ocupados): é chamada a cada 5 min pelo
// cron-job.org, com o header x-cron-secret, como /api/cron/sincronizacao.
export async function GET(req: NextRequest) {
  const segredo = req.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || segredo !== process.env.CRON_SECRET) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  }

  const agora = new Date();
  let lembretes: Record<string, unknown>;
  try {
    lembretes = { ok: true, ...(await processarLembretes30min(agora)) };
  } catch (erro) {
    // processarLembretes30min só lança em falha de banco fora do laço (busca
    // do canal ou dos candidatos). Responde 200 para não marcar o agendador
    // como falho por causa do aviso; o log fica na Vercel.
    console.error("[lembrete 30min] falha no cron:", erro instanceof Error ? erro.message : "erro desconhecido");
    lembretes = { ok: false, erro: "falha ao processar lembretes de 30 min" };
  }

  let linksMeet: Record<string, unknown>;
  try {
    linksMeet = { ok: true, ...(await processarLinksMeet(agora)) };
  } catch (erro) {
    console.error("[link meet auto] falha no cron:", erro instanceof Error ? erro.message : "erro desconhecido");
    linksMeet = { ok: false, erro: "falha ao processar links do Meet" };
  }

  // Formato antigo (campos do aviso de 30 min na raiz) mantido para quem lê
  // o log do cron-job.org; o link do Meet vem em `linksMeet`.
  return NextResponse.json({ ...lembretes, linksMeet });
}
