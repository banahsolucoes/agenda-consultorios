import { NextRequest, NextResponse } from "next/server";
import { processarGravacaoMovida } from "@/lib/whatsapp/avisoGravacaoEnvio";
import { pastaIdValido } from "@/lib/whatsapp/avisoGravacao";

// POST /api/gravacao-movida — chamado pelo Apps Script da conta Google da
// Pâmela logo depois de mover a gravação ou a transcrição do Meet para a
// pasta da paciente no Drive (ARCHITECTURE.md §10.26). Header x-cron-secret =
// CRON_SECRET (o middleware deixa passar sem sessão; a checagem é aqui).
// Corpo: { pastaId, nomeArquivo, dataHoraGravacao (ISO) }.
// Respostas: 200 com { ok, situacao, agendamentoId?, motivo? } em todo caso
// tratado (enviado, ja_enviado, simulado, nao_encontrada, nao_enviado);
// 502 se a Meta recusou (dá para tentar de novo); 400 corpo inválido; 401.
export async function POST(req: NextRequest) {
  const segredo = req.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || segredo !== process.env.CRON_SECRET) {
    return NextResponse.json({ erro: "não autorizado" }, { status: 401 });
  }

  let corpo: Record<string, unknown>;
  try {
    corpo = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ erro: "corpo JSON inválido" }, { status: 400 });
  }
  const pastaId = typeof corpo?.pastaId === "string" ? corpo.pastaId.trim() : "";
  const nomeArquivo = typeof corpo?.nomeArquivo === "string" ? corpo.nomeArquivo.trim() : "";
  const dataHora = typeof corpo?.dataHoraGravacao === "string" ? new Date(corpo.dataHoraGravacao) : null;
  if (!pastaIdValido(pastaId) || !nomeArquivo || !dataHora || Number.isNaN(dataHora.getTime())) {
    return NextResponse.json(
      { erro: "informe pastaId (id da pasta do Drive), nomeArquivo e dataHoraGravacao (ISO)" },
      { status: 400 }
    );
  }

  try {
    const r = await processarGravacaoMovida({ pastaId, nomeArquivo, dataHoraGravacao: dataHora });
    const status = r.situacao === "falha_envio" ? 502 : 200;
    return NextResponse.json({ ok: r.situacao !== "falha_envio", ...r }, { status });
  } catch (erro) {
    console.error("[aviso gravacao] falha:", erro instanceof Error ? erro.message : "erro desconhecido");
    return NextResponse.json({ ok: false, erro: "falha ao processar a gravação" }, { status: 500 });
  }
}
