import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getUsuarioLogado } from "@/lib/auth";
import { pode } from "@/lib/permissoes";
import { registrarLog } from "@/lib/auditoria";
import { etapaAutomaticaDoCartao, montarFunil } from "@/lib/funil";
import { carregarDadosFunil } from "@/lib/funilDados";
import { ETAPAS_COM_MOTIVO, MAX_CARACTERES_MOTIVO, ROTULO_ETAPA, etapaDaFaixa, type EtapaFunil } from "@/lib/funilEtapas";

// PATCH /api/funil/etapa — { alvo: "conversa"|"paciente", id, faixa, etapa, motivo? }
// Grava a etapa manual do cartão arrastado (ARCHITECTURE.md §16). Soltar na
// coluna que o cálculo já daria limpa a etapa manual. O motivo só é gravado
// em Perdido / Em espera. Não muda de faixa: a etapa tem de ser da faixa em
// que o cartão está agora.
export async function PATCH(req: NextRequest) {
  const usuario = await getUsuarioLogado();
  if (!usuario) return NextResponse.json({ erro: "não autenticado" }, { status: 401 });

  const body = await req.json().catch(() => null);
  const alvo = body?.alvo === "conversa" || body?.alvo === "paciente" ? body.alvo : null;
  const faixa = body?.faixa === "leads" || body?.faixa === "pacientes" ? body.faixa : null;
  const id = typeof body?.id === "string" ? body.id : "";
  const etapa = typeof body?.etapa === "string" ? body.etapa : "";
  if (!alvo || !faixa || !id || !etapaDaFaixa(faixa, etapa)) {
    return NextResponse.json({ erro: "dados inválidos" }, { status: 400 });
  }
  if (!pode(usuario.papel, faixa === "leads" ? "atenderWhatsapp" : "operarAgenda")) {
    return NextResponse.json({ erro: "sem permissão" }, { status: 403 });
  }

  const dados = { ...(await carregarDadosFunil(usuario.clinicaId)), agora: new Date() };
  const funil = montarFunil(dados);
  const cartao = (faixa === "leads" ? funil.leads : funil.pacientes).find((c) => c.alvo === alvo && c.id === id);
  if (!cartao) return NextResponse.json({ erro: "cartão não encontrado nesta faixa" }, { status: 404 });

  const automatica = etapaAutomaticaDoCartao(cartao, dados);
  const motivoBruto = typeof body?.motivo === "string" ? body.motivo.trim().slice(0, MAX_CARACTERES_MOTIVO) : "";
  const voltaAoAutomatico = etapa === automatica;
  const data = voltaAoAutomatico
    ? { funilEtapaManual: null, funilMotivo: null, funilEtapaManualEm: null }
    : {
        funilEtapaManual: etapa,
        funilMotivo: ETAPAS_COM_MOTIVO.has(etapa as EtapaFunil) && motivoBruto ? motivoBruto : null,
        funilEtapaManualEm: dados.agora,
      };

  // updateMany com clinicaId: o id veio do cliente.
  const atualizados =
    alvo === "conversa"
      ? await prisma.conversaWhatsapp.updateMany({ where: { id, clinicaId: usuario.clinicaId }, data })
      : await prisma.paciente.updateMany({ where: { id, clinicaId: usuario.clinicaId }, data });
  if (atualizados.count === 0) return NextResponse.json({ erro: "cartão não encontrado" }, { status: 404 });

  const rotulo = ROTULO_ETAPA[etapa as EtapaFunil];
  await registrarLog(
    usuario.clinicaId,
    usuario.id,
    "FUNIL_ETAPA",
    voltaAoAutomatico
      ? `Funil: ${cartao.nome} voltou para ${rotulo} (automático)`
      : `Funil: moveu ${cartao.nome} para ${rotulo}${data.funilMotivo ? ` — motivo: ${data.funilMotivo}` : ""}`
  );

  return NextResponse.json({ ok: true, manual: !voltaAoAutomatico });
}
