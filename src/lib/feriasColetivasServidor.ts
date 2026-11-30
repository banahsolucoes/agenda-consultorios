// Férias coletivas (ARCHITECTURE.md §17) — acesso ao banco: prévia,
// aplicar e desfazer. As regras puras estão em src/lib/feriasColetivas.ts.
//
// Aplicar e desfazer são UMA transação cada (tudo ou nada, nunca metade da
// agenda movida), sob o lock da clínica para férias e os locks de cada
// paciente afetado (os mesmos de empurrar/adiar/mover, D9). A fila do
// Google (CALENDAR_ATUALIZAR — mantém evento e Meet — ou CALENDAR_CRIAR para
// sessão sem evento) e o LogAuditoria entram na mesma transação; depois do
// commit, um único disparo imediato do worker (o resto vai pelo cron).

import type { Prisma } from "@/generated/prisma";
import { prisma } from "@/lib/prisma";
import { camposAoMudarInicio } from "@/lib/agendamentoInicio";
import { travarPaciente } from "@/lib/excecaoCadencia";
import { dispararProcessamentoImediato } from "@/lib/sincronizacao";
import type { SessaoParaConflito } from "@/lib/conflitoSemana";
import {
  LIMITE_SESSOES_FERIAS,
  STATUS_MOVIDOS_FERIAS,
  avaliarDesfazerFerias,
  deslocarSemanasSP,
  formatarSessaoFerias,
  montarPreviaFerias,
  type AvaliacaoDesfazerFerias,
  type ParametrosFerias,
  type PreviaFerias,
  type SessaoFerias,
  type SessaoFixaFerias,
} from "@/lib/feriasColetivas";

type Db = Prisma.TransactionClient;

const DIA_MS = 24 * 60 * 60 * 1000;
export const OPCOES_TRANSACAO_FERIAS = { timeout: 60_000, maxWait: 10_000 };
export const ACAO_LOG_FERIAS = "FERIAS_COLETIVAS";
export const ACAO_LOG_FERIAS_DESFEITA = "FERIAS_COLETIVAS_DESFEITA";

export class ErroFerias extends Error {
  constructor(public status: number, mensagem: string, public detalhes: string[] = []) {
    super(mensagem);
  }
}

// Recorte das férias: sessões da clínica com início >= aPartirDe (00:00 SP),
// AGENDADA/REAGENDADA, não arquivadas, de paciente (e de mentorado, se
// marcado).
export function filtroSessoesFerias(clinicaId: string, params: Pick<ParametrosFerias, "aPartirDe" | "incluirMentoria">) {
  return {
    clinicaId,
    inicio: { gte: params.aPartirDe },
    status: { in: [...STATUS_MOVIDOS_FERIAS] },
    arquivada: false,
    OR: params.incluirMentoria
      ? [{ pacienteId: { not: null } }, { alunoId: { not: null } }]
      : [{ pacienteId: { not: null } }],
  } satisfies Prisma.AgendamentoWhereInput;
}

type SessaoCarregada = SessaoFerias & { googleEventId: string | null };

async function carregarSessoes(db: Db, clinicaId: string, params: ParametrosFerias): Promise<SessaoCarregada[]> {
  const linhas = await db.agendamento.findMany({
    where: filtroSessoesFerias(clinicaId, params),
    orderBy: [{ inicio: "asc" }, { id: "asc" }],
    select: {
      id: true,
      inicio: true,
      duracaoMin: true,
      status: true,
      confirmada: true,
      pacienteId: true,
      alunoId: true,
      pacoteId: true,
      numeroSessao: true,
      googleEventId: true,
      paciente: { select: { nome: true } },
      aluno: { select: { nomeCompleto: true } },
      pacote: { select: { frequenciaSemanal: true } },
    },
  });
  return linhas.map((s) => ({
    id: s.id,
    inicio: s.inicio,
    duracaoMin: s.duracaoMin,
    status: s.status,
    confirmada: s.confirmada,
    pacienteId: s.pacienteId,
    alunoId: s.alunoId,
    pacoteId: s.pacoteId,
    numeroSessao: s.numeroSessao,
    googleEventId: s.googleEventId,
    nome: s.paciente?.nome ?? s.aluno?.nomeCompleto ?? "Sessão",
    limiteCadencia: s.pacote?.frequenciaSemanal ?? 1,
  }));
}

// ------------------------------------------------------------------ prévia

export async function calcularPreviaFerias(clinicaId: string, params: ParametrosFerias): Promise<PreviaFerias> {
  const sessoes = await carregarSessoes(prisma, clinicaId, params);
  if (sessoes.length === 0) {
    return montarPreviaFerias({ sessoes, semanas: params.semanas, fixasAgenda: [], fixasPorPaciente: new Map() });
  }

  const ids = sessoes.map((s) => s.id);
  const novas = sessoes.map((s) => deslocarSemanasSP(s.inicio, params.semanas).getTime());
  const janelaInicio = new Date(Math.min(...novas) - DIA_MS);
  const janelaFim = new Date(Math.max(...novas) + DIA_MS);
  const pacienteIds = [...new Set(sessoes.map((s) => s.pacienteId).filter((p): p is string => Boolean(p)))];

  const [fixasDb, doPacienteDb] = await Promise.all([
    // Agenda que fica parada perto das novas datas (sobreposição).
    prisma.agendamento.findMany({
      where: {
        clinicaId,
        id: { notIn: ids },
        status: { not: "CANCELADA" },
        arquivada: false,
        inicio: { gte: janelaInicio, lte: janelaFim },
      },
      select: {
        id: true,
        inicio: true,
        duracaoMin: true,
        paciente: { select: { nome: true } },
        aluno: { select: { nomeCompleto: true } },
      },
    }),
    // Demais sessões dos pacientes afetados (cadência).
    prisma.agendamento.findMany({
      where: { pacienteId: { in: pacienteIds }, id: { notIn: ids }, status: { not: "CANCELADA" } },
      select: { id: true, inicio: true, status: true, pacienteId: true },
    }),
  ]);

  const fixasAgenda: SessaoFixaFerias[] = fixasDb.map((f) => ({
    id: f.id,
    inicio: f.inicio,
    duracaoMin: f.duracaoMin,
    nome: f.paciente?.nome ?? f.aluno?.nomeCompleto ?? "Sessão",
  }));
  const fixasPorPaciente = new Map<string, SessaoParaConflito[]>();
  for (const s of doPacienteDb) {
    if (!s.pacienteId) continue;
    const lista = fixasPorPaciente.get(s.pacienteId) ?? [];
    lista.push({ id: s.id, inicio: s.inicio, status: s.status });
    fixasPorPaciente.set(s.pacienteId, lista);
  }

  return montarPreviaFerias({ sessoes, semanas: params.semanas, fixasAgenda, fixasPorPaciente });
}

// ------------------------------------------------------------------ aplicar

async function travarClinicaFerias(tx: Db, clinicaId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ferias-coletivas:${clinicaId}`}))`;
}

// Locks de paciente em ordem fixa (evita deadlock com outro lote).
async function travarPacientes(tx: Db, pacienteIds: (string | null)[]): Promise<void> {
  const unicos = [...new Set(pacienteIds.filter((p): p is string => Boolean(p)))].sort();
  for (const id of unicos) await travarPaciente(tx, id);
}

export interface ResultadoAplicarFerias {
  feriasId: string;
  totalSessoes: number;
  totalPacientes: number;
  totalPacotes: number;
  semanas: number;
}

export async function aplicarFerias({
  clinicaId,
  usuarioId,
  params,
  totalEsperado,
}: {
  clinicaId: string;
  usuarioId: string;
  params: ParametrosFerias;
  totalEsperado: number;
}): Promise<ResultadoAplicarFerias> {
  const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { googleConectado: true } });
  const googleConectado = Boolean(clinica?.googleConectado);
  const dias = 7 * params.semanas;

  const resultado = await prisma.$transaction(async (tx) => {
    await travarClinicaFerias(tx, clinicaId);
    const primeiraLeitura = await carregarSessoes(tx, clinicaId, params);
    await travarPacientes(tx, primeiraLeitura.map((s) => s.pacienteId));
    // Relê já com os locks: alguém pode ter mexido entre a leitura e o lock.
    const sessoes = await carregarSessoes(tx, clinicaId, params);

    if (sessoes.length === 0) throw new ErroFerias(400, "Nenhuma sessão a partir dessa data. Nada foi movido.");
    if (sessoes.length > LIMITE_SESSOES_FERIAS) {
      throw new ErroFerias(400, `São ${sessoes.length} sessões — acima do limite de ${LIMITE_SESSOES_FERIAS} por vez. Nada foi movido.`);
    }
    const mesmasIds =
      sessoes.length === primeiraLeitura.length && sessoes.every((s, i) => s.id === primeiraLeitura[i].id);
    if (sessoes.length !== totalEsperado || !mesmasIds) {
      throw new ErroFerias(
        409,
        `A agenda mudou desde a prévia (${sessoes.length} sessões agora, ${totalEsperado} na prévia). Veja a prévia de novo. Nada foi movido.`
      );
    }

    const movimentos = sessoes.map((s) => ({ sessao: s, depois: deslocarSemanasSP(s.inicio, params.semanas) }));
    const pacienteIds = new Set(sessoes.map((s) => s.pacienteId).filter(Boolean));
    const pacoteIds = [...new Set(sessoes.map((s) => s.pacoteId).filter((p): p is string => Boolean(p)))];

    const lote = await tx.feriasColetivas.create({
      data: {
        clinicaId,
        usuarioId,
        aPartirDe: params.aPartirDe,
        semanas: params.semanas,
        incluiuMentoria: params.incluirMentoria,
        totalSessoes: sessoes.length,
        totalPacientes: pacienteIds.size,
      },
      select: { id: true },
    });

    for (const { sessao, depois } of movimentos) {
      await tx.agendamento.update({
        where: { id: sessao.id },
        // Status mantido (REAGENDADA continua REAGENDADA). Início mudou →
        // perde confirmação, confirmação do dia, aviso de 30 min e link
        // automático (camposAoMudarInicio, §10.18).
        data: {
          inicio: depois,
          ...camposAoMudarInicio(sessao.inicio, depois),
          ...(googleConectado ? { googleSyncStatus: "PENDENTE" as const } : {}),
        },
      });
    }

    await tx.feriasColetivasSessao.createMany({
      data: movimentos.map(({ sessao, depois }) => ({
        feriasId: lote.id,
        agendamentoId: sessao.id,
        inicioAntes: sessao.inicio,
        inicioDepois: depois,
      })),
    });

    if (pacoteIds.length > 0) {
      // Validade do Funil: fimValidade soma validadeExtraDias; dataInicial
      // nunca muda.
      await tx.pacote.updateMany({ where: { id: { in: pacoteIds } }, data: { validadeExtraDias: { increment: dias } } });
      await tx.feriasColetivasPacote.createMany({
        data: pacoteIds.map((pacoteId) => ({ feriasId: lote.id, pacoteId, diasAdicionados: dias })),
      });
    }

    if (googleConectado) {
      await tx.sincronizacaoPendente.createMany({
        data: movimentos.map(({ sessao }) => ({
          clinicaId,
          tipo: sessao.googleEventId ? ("CALENDAR_ATUALIZAR" as const) : ("CALENDAR_CRIAR" as const),
          payload: { agendamentoId: sessao.id },
        })),
      });
    }

    const primeira = movimentos[0];
    await tx.logAuditoria.create({
      data: {
        clinicaId,
        usuarioId,
        acao: ACAO_LOG_FERIAS,
        detalhe:
          `Férias coletivas: empurrou ${sessoes.length} sessões de ${pacienteIds.size} pacientes em ${params.semanas} semana(s), ` +
          `a partir de ${params.aPartirDeISO.split("-").reverse().join("/")}` +
          `${params.incluirMentoria ? " (com mentoria)" : ""}; ${pacoteIds.length} pacotes com +${dias} dias de validade; ` +
          `1ª: ${formatarSessaoFerias(primeira.sessao.inicio)} → ${formatarSessaoFerias(primeira.depois)} (lote ${lote.id})`,
      },
    });

    return {
      feriasId: lote.id,
      totalSessoes: sessoes.length,
      totalPacientes: pacienteIds.size,
      totalPacotes: pacoteIds.length,
      semanas: params.semanas,
    };
  }, OPCOES_TRANSACAO_FERIAS);

  if (googleConectado) dispararProcessamentoImediato();
  return resultado;
}

// ----------------------------------------------------------------- desfazer

export interface UltimoLoteFerias {
  id: string;
  aPartirDe: Date;
  semanas: number;
  incluiuMentoria: boolean;
  totalSessoes: number;
  totalPacientes: number;
  aplicadoEm: Date;
  aplicadoPor: string | null;
  desfeitoEm: Date | null;
  desfeitoPor: string | null;
  // Só quando ainda não foi desfeito.
  avaliacao: {
    voltam: number;
    ficam: { nome: string; motivo: string }[];
    bloqueios: string[];
  } | null;
}

async function carregarLote(db: Db, clinicaId: string) {
  return db.feriasColetivas.findFirst({
    where: { clinicaId },
    orderBy: { aplicadoEm: "desc" },
    include: {
      usuario: { select: { nome: true } },
      desfeitoPor: { select: { nome: true } },
      pacotes: true,
      sessoes: {
        include: {
          agendamento: {
            select: {
              id: true,
              inicio: true,
              status: true,
              arquivada: true,
              pacienteId: true,
              googleEventId: true,
              paciente: { select: { nome: true } },
              aluno: { select: { nomeCompleto: true } },
            },
          },
        },
      },
    },
  });
}

type LoteCarregado = NonNullable<Awaited<ReturnType<typeof carregarLote>>>;

function avaliarLote(lote: LoteCarregado, agora: Date): AvaliacaoDesfazerFerias {
  return avaliarDesfazerFerias(
    lote.sessoes.map((item) => ({
      agendamentoId: item.agendamentoId,
      nome: item.agendamento.paciente?.nome ?? item.agendamento.aluno?.nomeCompleto ?? "Sessão",
      inicioAntes: item.inicioAntes,
      inicioDepois: item.inicioDepois,
      atual: { inicio: item.agendamento.inicio, status: item.agendamento.status, arquivada: item.agendamento.arquivada },
    })),
    agora
  );
}

// Último lote da clínica (só ele pode ser desfeito) com a avaliação do desfazer.
export async function carregarUltimoLoteFerias(clinicaId: string, agora: Date): Promise<UltimoLoteFerias | null> {
  const lote = await carregarLote(prisma, clinicaId);
  if (!lote) return null;
  const avaliacao = lote.desfeitoEm ? null : avaliarLote(lote, agora);
  return {
    id: lote.id,
    aPartirDe: lote.aPartirDe,
    semanas: lote.semanas,
    incluiuMentoria: lote.incluiuMentoria,
    totalSessoes: lote.totalSessoes,
    totalPacientes: lote.totalPacientes,
    aplicadoEm: lote.aplicadoEm,
    aplicadoPor: lote.usuario?.nome ?? null,
    desfeitoEm: lote.desfeitoEm,
    desfeitoPor: lote.desfeitoPor?.nome ?? null,
    avaliacao: avaliacao
      ? {
          voltam: avaliacao.voltam.length,
          ficam: avaliacao.ficam.map(({ nome, motivo }) => ({ nome, motivo })),
          bloqueios: avaliacao.bloqueios,
        }
      : null,
  };
}

export interface ResultadoDesfazerFerias {
  feriasId: string;
  voltaram: number;
  ficaram: number;
}

export async function desfazerFerias({
  clinicaId,
  usuarioId,
  feriasId,
  agora,
}: {
  clinicaId: string;
  usuarioId: string;
  feriasId: string;
  agora: Date;
}): Promise<ResultadoDesfazerFerias> {
  const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId }, select: { googleConectado: true } });
  const googleConectado = Boolean(clinica?.googleConectado);

  const resultado = await prisma.$transaction(async (tx) => {
    await travarClinicaFerias(tx, clinicaId);
    const previo = await carregarLote(tx, clinicaId);
    if (!previo || previo.id !== feriasId) {
      throw new ErroFerias(409, "Só o último lote de férias coletivas pode ser desfeito.");
    }
    if (previo.desfeitoEm) throw new ErroFerias(409, "Este lote de férias coletivas já foi desfeito.");

    await travarPacientes(tx, previo.sessoes.map((s) => s.agendamento.pacienteId));
    const lote = (await carregarLote(tx, clinicaId))!;
    const avaliacao = avaliarLote(lote, agora);
    if (avaliacao.bloqueios.length > 0) {
      throw new ErroFerias(409, "Não é possível desfazer: há sessões alteradas depois das férias. Nada foi movido.", avaliacao.bloqueios);
    }

    const porId = new Map(lote.sessoes.map((s) => [s.agendamentoId, s.agendamento]));
    for (const item of avaliacao.voltam) {
      await tx.agendamento.update({
        where: { id: item.agendamentoId },
        data: {
          inicio: item.inicioAntes,
          ...camposAoMudarInicio(item.inicioDepois, item.inicioAntes),
          ...(googleConectado ? { googleSyncStatus: "PENDENTE" as const } : {}),
        },
      });
    }

    for (const p of lote.pacotes) {
      await tx.pacote.update({ where: { id: p.pacoteId }, data: { validadeExtraDias: { decrement: p.diasAdicionados } } });
    }

    await tx.feriasColetivas.update({ where: { id: lote.id }, data: { desfeitoEm: agora, desfeitoPorId: usuarioId } });

    if (googleConectado && avaliacao.voltam.length > 0) {
      await tx.sincronizacaoPendente.createMany({
        data: avaliacao.voltam.map((item) => ({
          clinicaId,
          tipo: porId.get(item.agendamentoId)?.googleEventId ? ("CALENDAR_ATUALIZAR" as const) : ("CALENDAR_CRIAR" as const),
          payload: { agendamentoId: item.agendamentoId },
        })),
      });
    }

    await tx.logAuditoria.create({
      data: {
        clinicaId,
        usuarioId,
        acao: ACAO_LOG_FERIAS_DESFEITA,
        detalhe:
          `Desfez as férias coletivas de ${lote.semanas} semana(s) (lote ${lote.id}): ${avaliacao.voltam.length} sessões voltaram` +
          `${avaliacao.ficam.length ? `, ${avaliacao.ficam.length} ficaram (${avaliacao.ficam.map((f) => `${f.nome}: ${f.motivo}`).join("; ")})` : ""}` +
          `; ${lote.pacotes.length} pacotes perderam os dias extras de validade`,
      },
    });

    return { feriasId: lote.id, voltaram: avaliacao.voltam.length, ficaram: avaliacao.ficam.length };
  }, OPCOES_TRANSACAO_FERIAS);

  if (googleConectado && resultado.voltaram > 0) dispararProcessamentoImediato();
  return resultado;
}
