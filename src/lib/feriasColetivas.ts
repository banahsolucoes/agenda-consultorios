// Férias coletivas (ARCHITECTURE.md §17) — regras puras, sem Prisma nem
// rede (testadas em feriasColetivas.test.ts): data nova de cada sessão,
// leitura dos parâmetros, feriados nacionais, avisos da prévia (sobreposição,
// dia sem atendimento, cadência) e a avaliação do desfazer. O acesso ao banco
// fica em src/lib/feriasColetivasServidor.ts.

import { componentesSP, criarDataSP, formatarHoraSP } from "@/lib/timezone";
import { validarCadenciaLote, type SessaoParaConflito } from "@/lib/conflitoSemana";

export const SEMANAS_MIN_FERIAS = 1;
export const SEMANAS_MAX_FERIAS = 12;
// Trava de segurança da transação única (tudo ou nada).
export const LIMITE_SESSOES_FERIAS = 1000;
// Status que andam com as férias. REALIZADA/NAO_REALIZADA/CANCELADA ficam.
export const STATUS_MOVIDOS_FERIAS = ["AGENDADA", "REAGENDADA"] as const;

const DIA_MS = 24 * 60 * 60 * 1000;
const DIAS_SEMANA_CURTO = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

// ------------------------------------------------------------------ datas

// Mesmo dia da semana e mesmo horário de parede em São Paulo, N semanas
// depois. Soma dias de CALENDÁRIO de SP (não 7×24h em ms): o horário de
// parede se mantém mesmo atravessando mudança de fuso (horário de verão) e
// a virada de mês/ano é normalizada pelo Date.UTC dentro de criarDataSP.
export function deslocarSemanasSP(inicio: Date, semanas: number): Date {
  const c = componentesSP(inicio);
  const base = criarDataSP(c.ano, c.mes, c.dia + 7 * semanas, c.hora, c.minuto, c.segundo);
  return new Date(base.getTime() + inicio.getUTCMilliseconds());
}

// "21/12 seg 14:00"
export function formatarSessaoFerias(data: Date): string {
  const c = componentesSP(data);
  const dd = String(c.dia).padStart(2, "0");
  const mm = String(c.mes).padStart(2, "0");
  return `${dd}/${mm} ${DIAS_SEMANA_CURTO[c.diaSemana]} ${formatarHoraSP(data)}`;
}

export type ParametrosFerias = {
  aPartirDeISO: string; // "YYYY-MM-DD"
  aPartirDe: Date; // 00:00 de São Paulo desse dia
  semanas: number;
  incluirMentoria: boolean;
};

// Valida o que vem da tela (query string ou corpo JSON). "A partir de" não
// pode ser antes de hoje (SP): férias não reescrevem o passado.
export function lerParametrosFerias(
  entrada: { aPartirDe?: unknown; semanas?: unknown; incluirMentoria?: unknown },
  agora: Date
): { ok: true; params: ParametrosFerias } | { ok: false; erro: string } {
  const texto = typeof entrada.aPartirDe === "string" ? entrada.aPartirDe.trim() : "";
  const m = DATA_ISO.exec(texto);
  if (!m) return { ok: false, erro: "Informe a data \"A partir de\"." };
  const [ano, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const checagem = new Date(Date.UTC(ano, mes - 1, dia));
  if (checagem.getUTCFullYear() !== ano || checagem.getUTCMonth() !== mes - 1 || checagem.getUTCDate() !== dia) {
    return { ok: false, erro: "Data \"A partir de\" inválida." };
  }
  const aPartirDe = criarDataSP(ano, mes, dia, 0, 0, 0);
  const hoje = componentesSP(agora);
  if (aPartirDe.getTime() < criarDataSP(hoje.ano, hoje.mes, hoje.dia, 0, 0, 0).getTime()) {
    return { ok: false, erro: "A data \"A partir de\" não pode ser antes de hoje." };
  }

  const bruto = typeof entrada.semanas === "string" ? entrada.semanas.trim() : entrada.semanas;
  const semanas = typeof bruto === "number" ? bruto : typeof bruto === "string" && bruto !== "" ? Number(bruto) : NaN;
  if (!Number.isInteger(semanas) || semanas < SEMANAS_MIN_FERIAS || semanas > SEMANAS_MAX_FERIAS) {
    return { ok: false, erro: `Informe de ${SEMANAS_MIN_FERIAS} a ${SEMANAS_MAX_FERIAS} semanas.` };
  }

  const inc = entrada.incluirMentoria;
  const incluirMentoria = inc === true || inc === "true" || inc === "1";
  return { ok: true, params: { aPartirDeISO: texto, aPartirDe, semanas, incluirMentoria } };
}

// --------------------------------------------------------------- feriados

// Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano).
export function domingoDePascoa(ano: number): { mes: number; dia: number } {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return { mes, dia };
}

const FERIADOS_FIXOS: [number, number, string][] = [
  [1, 1, "Confraternização Universal"],
  [4, 21, "Tiradentes"],
  [5, 1, "Dia do Trabalho"],
  [9, 7, "Independência"],
  [10, 12, "Nossa Senhora Aparecida"],
  [11, 2, "Finados"],
  [11, 15, "Proclamação da República"],
  [11, 20, "Consciência Negra"],
  [12, 25, "Natal"],
];

// Feriados nacionais do ano, chave "MM-DD". Carnaval e Corpus Christi são
// ponto facultativo federal, mas na prática param o atendimento — entram
// como aviso (nunca bloqueiam).
export function feriadosNacionais(ano: number): Map<string, string> {
  const mapa = new Map<string, string>();
  const chave = (mes: number, dia: number) => `${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
  for (const [mes, dia, nome] of FERIADOS_FIXOS) mapa.set(chave(mes, dia), nome);

  const p = domingoDePascoa(ano);
  const pascoaUTC = Date.UTC(ano, p.mes - 1, p.dia);
  const relativo = (dias: number, nome: string) => {
    const d = new Date(pascoaUTC + dias * DIA_MS);
    mapa.set(chave(d.getUTCMonth() + 1, d.getUTCDate()), nome);
  };
  relativo(-48, "Carnaval");
  relativo(-47, "Carnaval");
  relativo(-2, "Sexta-feira Santa");
  relativo(60, "Corpus Christi");
  return mapa;
}

// Motivo do aviso "dia sem atendimento": SÓ sábado, domingo e feriado
// nacional (decisão de 2026-11-30 — sexta e 18h são atendimento regular).
export function motivoDiaSemAtendimento(data: Date): string | null {
  const c = componentesSP(data);
  const motivos: string[] = [];
  if (c.diaSemana === 6) motivos.push("sábado");
  if (c.diaSemana === 0) motivos.push("domingo");
  const feriado = feriadosNacionais(c.ano).get(`${String(c.mes).padStart(2, "0")}-${String(c.dia).padStart(2, "0")}`);
  if (feriado) motivos.push(`feriado (${feriado})`);
  return motivos.length ? motivos.join(", ") : null;
}

// ----------------------------------------------------------------- prévia

export interface SessaoFerias {
  id: string;
  inicio: Date;
  duracaoMin: number;
  status: string;
  confirmada: boolean;
  pacienteId: string | null;
  alunoId: string | null;
  nome: string; // paciente ou mentorado
  pacoteId: string | null;
  limiteCadencia: number; // Pacote.frequenciaSemanal (1 sem pacote)
  numeroSessao: number | null;
}

// Sessão que NÃO se move (fora do recorte), usada só para os avisos.
export interface SessaoFixaFerias {
  id: string;
  inicio: Date;
  duracaoMin: number;
  nome: string;
}

export interface LinhaPreviaFerias {
  agendamentoId: string;
  de: string;
  para: string;
  status: string;
  confirmada: boolean;
  avisos: string[];
}

export interface PessoaPreviaFerias {
  chave: string;
  nome: string;
  tipo: "PACIENTE" | "MENTORADO";
  linhas: LinhaPreviaFerias[];
}

export interface MovimentoFerias {
  agendamentoId: string;
  pacienteId: string | null;
  pacoteId: string | null;
  inicioAntes: Date;
  inicioDepois: Date;
}

export interface PreviaFerias {
  totalSessoes: number;
  totalPacientes: number;
  totalMentorados: number;
  totalPacotes: number;
  confirmadasPerdem: number;
  diasExtraValidade: number;
  pessoas: PessoaPreviaFerias[];
  avisos: { sobreposicao: string[]; diaSemAtendimento: string[]; cadencia: string[] };
  movimentos: MovimentoFerias[];
}

interface Intervalo {
  id: string;
  nome: string;
  inicio: Date;
  fim: number;
  movida: boolean;
}

// Pares de sessões que se sobrepõem no horário DEPOIS de mover, com ao
// menos uma movida (as fixas entre si não são assunto das férias).
export function encontrarSobreposicoes(
  movidas: { id: string; nome: string; inicio: Date; duracaoMin: number }[],
  fixas: SessaoFixaFerias[]
): { a: Intervalo; b: Intervalo }[] {
  const idsMovidas = new Set(movidas.map((m) => m.id));
  const todos: Intervalo[] = [
    ...movidas.map((m) => ({ id: m.id, nome: m.nome, inicio: m.inicio, fim: m.inicio.getTime() + m.duracaoMin * 60_000, movida: true })),
    ...fixas
      .filter((f) => !idsMovidas.has(f.id))
      .map((f) => ({ id: f.id, nome: f.nome, inicio: f.inicio, fim: f.inicio.getTime() + f.duracaoMin * 60_000, movida: false })),
  ].sort((x, y) => x.inicio.getTime() - y.inicio.getTime());

  const pares: { a: Intervalo; b: Intervalo }[] = [];
  let ativos: Intervalo[] = [];
  for (const atual of todos) {
    ativos = ativos.filter((x) => x.fim > atual.inicio.getTime());
    for (const outro of ativos) {
      if (outro.movida || atual.movida) pares.push({ a: outro, b: atual });
    }
    ativos.push(atual);
  }
  return pares;
}

// Monta a prévia (e os movimentos que o aplicar grava). `fixasAgenda` =
// sessões ativas da clínica perto das novas datas que não se movem;
// `fixasPorPaciente` = demais sessões de cada paciente afetado (cadência).
export function montarPreviaFerias({
  sessoes,
  semanas,
  fixasAgenda,
  fixasPorPaciente,
}: {
  sessoes: SessaoFerias[];
  semanas: number;
  fixasAgenda: SessaoFixaFerias[];
  fixasPorPaciente: Map<string, SessaoParaConflito[]>;
}): PreviaFerias {
  const ordenadas = [...sessoes].sort((a, b) => a.inicio.getTime() - b.inicio.getTime() || a.id.localeCompare(b.id));
  const novas = new Map(ordenadas.map((s) => [s.id, deslocarSemanasSP(s.inicio, semanas)]));
  const avisosLinha = new Map<string, string[]>(ordenadas.map((s) => [s.id, []]));
  const avisos = { sobreposicao: [] as string[], diaSemAtendimento: [] as string[], cadencia: [] as string[] };

  // Dia sem atendimento (sábado, domingo, feriado nacional).
  for (const s of ordenadas) {
    const nova = novas.get(s.id)!;
    const motivo = motivoDiaSemAtendimento(nova);
    if (motivo) {
      avisosLinha.get(s.id)!.push(motivo);
      avisos.diaSemAtendimento.push(`${s.nome} — ${formatarSessaoFerias(nova)}: ${motivo}`);
    }
  }

  // Sobreposição de horário depois de mover.
  const pares = encontrarSobreposicoes(
    ordenadas.map((s) => ({ id: s.id, nome: s.nome, inicio: novas.get(s.id)!, duracaoMin: s.duracaoMin })),
    fixasAgenda
  );
  for (const { a, b } of pares) {
    avisos.sobreposicao.push(
      `${formatarSessaoFerias(b.inicio)}: ${b.nome} coincide com ${a.nome} (${formatarHoraSP(a.inicio)}${a.movida ? "" : ", não movida"})`
    );
    if (a.movida) avisosLinha.get(a.id)!.push(`mesmo horário de ${b.nome}`);
    if (b.movida) avisosLinha.get(b.id)!.push(`mesmo horário de ${a.nome}`);
  }

  // Cadência do paciente (só aviso — o deslocamento uniforme a preserva).
  const porPaciente = new Map<string, SessaoFerias[]>();
  for (const s of ordenadas) {
    if (!s.pacienteId) continue;
    const lista = porPaciente.get(s.pacienteId) ?? [];
    lista.push(s);
    porPaciente.set(s.pacienteId, lista);
  }
  for (const [pacienteId, lista] of porPaciente) {
    const conflitos = validarCadenciaLote(
      lista.map((s) => ({
        id: s.id,
        novaData: novas.get(s.id)!,
        limite: s.limiteCadencia,
        rotulo: s.numeroSessao ? `sessão ${s.numeroSessao}` : undefined,
      })),
      fixasPorPaciente.get(pacienteId) ?? []
    );
    for (const c of conflitos) {
      avisosLinha.get(c.id)!.push(`cadência: ${c.mensagem}`);
      avisos.cadencia.push(`${lista[0].nome} — ${c.mensagem}`);
    }
  }

  const pessoas = new Map<string, PessoaPreviaFerias>();
  for (const s of ordenadas) {
    const chave = s.pacienteId ? `p:${s.pacienteId}` : `a:${s.alunoId ?? s.id}`;
    let pessoa = pessoas.get(chave);
    if (!pessoa) {
      pessoa = { chave, nome: s.nome, tipo: s.pacienteId ? "PACIENTE" : "MENTORADO", linhas: [] };
      pessoas.set(chave, pessoa);
    }
    pessoa.linhas.push({
      agendamentoId: s.id,
      de: formatarSessaoFerias(s.inicio),
      para: formatarSessaoFerias(novas.get(s.id)!),
      status: s.status,
      confirmada: s.confirmada,
      avisos: avisosLinha.get(s.id)!,
    });
  }

  const pacotes = new Set(ordenadas.map((s) => s.pacoteId).filter((p): p is string => Boolean(p)));
  return {
    totalSessoes: ordenadas.length,
    totalPacientes: new Set(ordenadas.map((s) => s.pacienteId).filter(Boolean)).size,
    totalMentorados: new Set(ordenadas.filter((s) => !s.pacienteId).map((s) => s.alunoId).filter(Boolean)).size,
    totalPacotes: pacotes.size,
    confirmadasPerdem: ordenadas.filter((s) => s.confirmada).length,
    diasExtraValidade: 7 * semanas,
    pessoas: [...pessoas.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    avisos,
    movimentos: ordenadas.map((s) => ({
      agendamentoId: s.id,
      pacienteId: s.pacienteId,
      pacoteId: s.pacoteId,
      inicioAntes: s.inicio,
      inicioDepois: novas.get(s.id)!,
    })),
  };
}

// --------------------------------------------------------------- desfazer

export interface ItemDesfazerFerias {
  agendamentoId: string;
  nome: string;
  inicioAntes: Date;
  inicioDepois: Date;
  // Estado atual da sessão; null = a sessão não existe mais.
  atual: { inicio: Date; status: string; arquivada: boolean } | null;
}

export interface AvaliacaoDesfazerFerias {
  voltam: ItemDesfazerFerias[];
  ficam: { agendamentoId: string; nome: string; motivo: string }[];
  bloqueios: string[];
}

// Desfazer só é seguro se ninguém mexeu à mão no que as férias moveram:
// sessão ativa com início diferente do gravado bloqueia (listada). Sessão
// que mudou de status (realizada, cancelada, arquivada) ou sumiu fica onde
// está. Voltar para uma data que já passou também bloqueia.
export function avaliarDesfazerFerias(itens: ItemDesfazerFerias[], agora: Date): AvaliacaoDesfazerFerias {
  const r: AvaliacaoDesfazerFerias = { voltam: [], ficam: [], bloqueios: [] };
  for (const item of itens) {
    const atual = item.atual;
    if (!atual) {
      r.ficam.push({ agendamentoId: item.agendamentoId, nome: item.nome, motivo: "sessão excluída" });
      continue;
    }
    const ativa = (STATUS_MOVIDOS_FERIAS as readonly string[]).includes(atual.status) && !atual.arquivada;
    if (!ativa) {
      const motivo = atual.arquivada ? "arquivada" : `status ${atual.status.toLowerCase().replace("_", " ")}`;
      r.ficam.push({ agendamentoId: item.agendamentoId, nome: item.nome, motivo });
      continue;
    }
    if (atual.inicio.getTime() !== item.inicioDepois.getTime()) {
      r.bloqueios.push(
        `${item.nome}: sessão de ${formatarSessaoFerias(item.inicioDepois)} foi movida depois das férias (está em ${formatarSessaoFerias(atual.inicio)})`
      );
      continue;
    }
    if (item.inicioAntes.getTime() < agora.getTime()) {
      r.bloqueios.push(`${item.nome}: a data original ${formatarSessaoFerias(item.inicioAntes)} já passou`);
      continue;
    }
    r.voltam.push(item);
  }
  return r;
}
