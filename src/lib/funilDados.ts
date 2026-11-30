// Carrega do banco o que as regras puras do Funil (src/lib/funil.ts) precisam.
// ARCHITECTURE.md §16. Usado por GET /api/funil e PATCH /api/funil/etapa.

import { prisma } from "@/lib/prisma";
import { TIPOS_SAIDA_AUTOMATICA } from "@/lib/ia/leadRegras";
import { TIPO_MENSAGEM_LEMBRETE_30MIN } from "@/lib/whatsapp/lembrete30min";
import type { ConversaFunil, PacienteFunil } from "@/lib/funil";

// Saídas que não contam como "a equipe respondeu".
const TIPOS_NAO_HUMANOS = [...TIPOS_SAIDA_AUTOMATICA, TIPO_MENSAGEM_LEMBRETE_30MIN];

export async function carregarDadosFunil(
  clinicaId: string
): Promise<{ conversas: ConversaFunil[]; pacientes: PacienteFunil[] }> {
  const [conversasDb, pacientesDb] = await Promise.all([
    // Leads: conversas LEAD de um CanalWhatsApp da clínica (canal do
    // consultório). As conversas LEAD de teste no número da agenda
    // (canalWhatsAppId null) ficam fora.
    prisma.conversaWhatsapp.findMany({
      where: { clinicaId, modo: "LEAD", canalWhatsAppId: { not: null } },
      select: {
        id: true,
        telefone: true,
        pacienteId: true,
        estado: true,
        criadoEm: true,
        ultimaMensagemEm: true,
        leadOrigem: true,
        leadNome: true,
        leadCta: true,
        contatoNome: true,
        funilEtapaManual: true,
        funilMotivo: true,
        funilEtapaManualEm: true,
      },
    }),
    prisma.paciente.findMany({
      where: { clinicaId },
      select: {
        id: true,
        nome: true,
        telefone: true,
        criadoEm: true,
        funilEtapaManual: true,
        funilMotivo: true,
        funilEtapaManualEm: true,
        pacotes: {
          select: { id: true, tipo: true, status: true, dataInicial: true, criadoEm: true, validadeExtraDias: true },
        },
        agendamentos: {
          select: {
            pacoteId: true,
            inicio: true,
            status: true,
            arquivada: true,
            criadoEm: true,
            tipoSessao: { select: { ehAtendimentoUnico: true } },
          },
        },
      },
    }),
  ]);

  const ids = conversasDb.map((c) => c.id);
  const [ultimas, humanas] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          prisma.mensagemWhatsapp.groupBy({
            by: ["conversaId", "direcao"],
            where: { conversaId: { in: ids } },
            _max: { criadoEm: true },
          }),
          prisma.mensagemWhatsapp.findMany({
            where: {
              conversaId: { in: ids },
              direcao: "saida",
              respondidaPorIa: false,
              tipo: { notIn: TIPOS_NAO_HUMANOS },
            },
            distinct: ["conversaId"],
            select: { conversaId: true },
          }),
        ]);

  const ultimaPor = new Map<string, Date>();
  for (const u of ultimas) if (u._max.criadoEm) ultimaPor.set(`${u.conversaId}:${u.direcao}`, u._max.criadoEm);
  const comHumano = new Set(humanas.map((h) => h.conversaId));

  const conversas: ConversaFunil[] = conversasDb.map((c) => ({
    ...c,
    ultimaEntradaEm: ultimaPor.get(`${c.id}:entrada`) ?? null,
    ultimaSaidaEm: ultimaPor.get(`${c.id}:saida`) ?? null,
    humanoRespondeu: comHumano.has(c.id),
  }));

  const pacientes: PacienteFunil[] = pacientesDb.map(({ agendamentos, ...p }) => ({
    ...p,
    sessoes: agendamentos.map((a) => ({
      pacoteId: a.pacoteId,
      inicio: a.inicio,
      status: a.status,
      arquivada: a.arquivada,
      criadoEm: a.criadoEm,
      ehAtendimentoUnico: a.tipoSessao?.ehAtendimentoUnico ?? false,
    })),
  }));

  return { conversas, pacientes };
}
