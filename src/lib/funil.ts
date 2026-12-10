// Regras puras do Funil (ARCHITECTURE.md §16): casamento lead → paciente,
// coluna calculada de cada cartão e prioridade da etapa manual. Sem Prisma
// nem rede (testadas em funil.test.ts). A rota GET /api/funil só carrega os
// dados e chama montarFunil.

import { tipoPacoteLabel } from "@/lib/labels";
import { TIMEZONE } from "@/lib/timezone";
import { normalizarTelefoneE164 } from "@/lib/whatsapp/telefone";
import { chaveTelefone } from "@/lib/whatsapp/leadsPlanilha";
import {
  type CartaoFunil,
  type EtapaFunil,
  type EtapaLead,
  type EtapaPaciente,
  type FaixaFunil,
  etapaDaFaixa,
} from "@/lib/funilEtapas";

const DIA_MS = 24 * 60 * 60 * 1000;
export const DIAS_LEAD_PARADO = 30;
export const MOTIVO_LEAD_PARADO = "sem resposta há 30 dias";
export const DIAS_AVISO_VALIDADE = 7;
export const SESSOES_AVISO_RENOVACAO = 2;
export const ORIGEM_CADASTRADO_NA_AGENDA = "Cadastrado na agenda";

// Sessões que ainda vão acontecer / já consumidas (mesmo critério de
// src/lib/finalizacao.ts: REALIZADA e NAO_REALIZADA consomem).
const A_REALIZAR = new Set(["AGENDADA", "REAGENDADA"]);
const CONSUMIDAS = new Set(["REALIZADA", "NAO_REALIZADA"]);

// ---------------------------------------------------------------- entradas

export interface SessaoFunil {
  pacoteId: string | null;
  inicio: Date;
  status: string;
  arquivada: boolean;
  criadoEm: Date;
  ehAtendimentoUnico: boolean; // tipoSessao.ehAtendimentoUnico (avaliação)
}

export interface PacoteFunil {
  id: string;
  tipo: string;
  status: string;
  dataInicial: Date;
  criadoEm: Date;
  // Dias extras de validade (férias coletivas, §17). Ausente = 0.
  validadeExtraDias?: number;
}

export interface EtapaManualGravada {
  funilEtapaManual: string | null;
  funilMotivo: string | null;
  funilEtapaManualEm: Date | null;
}

export interface PacienteFunil extends EtapaManualGravada {
  id: string;
  nome: string;
  telefone: string | null;
  criadoEm: Date;
  pacotes: PacoteFunil[];
  sessoes: SessaoFunil[];
}

export interface ConversaFunil extends EtapaManualGravada {
  id: string;
  telefone: string;
  pacienteId: string | null;
  estado: string;
  criadoEm: Date;
  ultimaMensagemEm: Date;
  leadOrigem: string | null;
  leadNome: string | null;
  leadCta: string | null;
  contatoNome: string | null;
  ultimaEntradaEm: Date | null;
  ultimaSaidaEm: Date | null;
  // Existe saída que não é da IA nem automática (modelo da planilha,
  // confirmação do dia, aviso de 30 min) — a equipe respondeu.
  humanoRespondeu: boolean;
}

// ---------------------------------------------------------------- utilidades

function maxData(...datas: (Date | null | undefined)[]): Date | null {
  let max: Date | null = null;
  for (const d of datas) if (d && (!max || d.getTime() > max.getTime())) max = d;
  return max;
}

function dataCurta(d: Date): string {
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TIMEZONE });
}

// Chave de casamento lead ↔ paciente: E.164 só dígitos, celular BR com ou sem
// o nono dígito dá a mesma chave (o wa_id da Meta às vezes vem sem ele).
export function chaveTelefoneFunil(bruto: string | null | undefined): string | null {
  if (!bruto) return null;
  const e164 = normalizarTelefoneE164(bruto);
  return e164 ? chaveTelefone(e164) : null;
}

// ---------------------------------------------------------------- etapa manual

// A etapa manual vale enquanto nenhum evento novo aconteceu depois dela, e só
// na faixa em que foi gravada. Nada é apagado: a etapa vencida só deixa de
// valer (o próximo arrasto sobrescreve).
export function etapaManualValida(
  gravada: EtapaManualGravada,
  ultimoEvento: Date | null,
  faixa: FaixaFunil
): { etapa: EtapaFunil; motivo: string | null } | null {
  const { funilEtapaManual: etapa, funilEtapaManualEm: em } = gravada;
  if (!etapa || !em || !etapaDaFaixa(faixa, etapa)) return null;
  if (ultimoEvento && ultimoEvento.getTime() > em.getTime()) return null;
  return { etapa: etapa as EtapaFunil, motivo: gravada.funilMotivo };
}

// Eventos que limpam a etapa manual — paciente: pacote novo ou agendamento novo.
export function ultimoEventoPaciente(p: Pick<PacienteFunil, "pacotes" | "sessoes">): Date | null {
  return maxData(...p.pacotes.map((x) => x.criadoEm), ...p.sessoes.map((s) => s.criadoEm));
}

// Lead: mensagem de entrada nova ou agendamento novo do paciente casado.
export function ultimoEventoLead(
  conversa: Pick<ConversaFunil, "ultimaEntradaEm">,
  paciente: Pick<PacienteFunil, "sessoes"> | null
): Date | null {
  return maxData(conversa.ultimaEntradaEm, ...(paciente?.sessoes.map((s) => s.criadoEm) ?? []));
}

// ---------------------------------------------------------------- pacientes

// Avaliação = pacote cujas sessões são todas de tipo atendimento único.
// Qualquer outro pacote (inclusive finalizado ou cancelado) é tratamento.
export function ehPacoteTratamento(pacote: PacoteFunil, sessoes: SessaoFunil[]): boolean {
  const doPacote = sessoes.filter((s) => s.pacoteId === pacote.id);
  return !(doPacote.length > 0 && doPacote.every((s) => s.ehAtendimentoUnico));
}

export function pacotesTratamento(p: Pick<PacienteFunil, "pacotes" | "sessoes">): PacoteFunil[] {
  return p.pacotes.filter((pc) => ehPacoteTratamento(pc, p.sessoes));
}

// Primeira avaliação futura (AGENDADA, não arquivada, tipo atendimento único).
export function avaliacaoFutura(p: Pick<PacienteFunil, "sessoes">, agora: Date): Date | null {
  let menor: Date | null = null;
  for (const s of p.sessoes) {
    if (!s.ehAtendimentoUnico || s.status !== "AGENDADA" || s.arquivada) continue;
    if (s.inicio.getTime() <= agora.getTime()) continue;
    if (!menor || s.inicio.getTime() < menor.getTime()) menor = s.inicio;
  }
  return menor;
}

// Validade contada de Pacote.dataInicial (+ Pacote.validadeExtraDias, que as
// férias coletivas somam, §17); AVULSA e PERSONALIZADO só por sessões.
export function diasValidade(tipo: string): number | null {
  switch (tipo) {
    case "MENSAL":
      return 30;
    case "BIMESTRAL":
      return 60;
    case "TRIMESTRAL":
      return 90;
    default:
      return null;
  }
}

export function fimValidade(pacote: Pick<PacoteFunil, "tipo" | "dataInicial" | "validadeExtraDias">): Date | null {
  const dias = diasValidade(pacote.tipo);
  if (dias === null) return null;
  return new Date(pacote.dataInicial.getTime() + (dias + (pacote.validadeExtraDias ?? 0)) * DIA_MS);
}

function sessoesRestantes(pacote: PacoteFunil, sessoes: SessaoFunil[]): number {
  return sessoes.filter((s) => s.pacoteId === pacote.id && A_REALIZAR.has(s.status)).length;
}

// Coluna automática do paciente. Soma todos os pacotes de tratamento ATIVO
// "vigentes" (com sessão a realizar e dentro da validade) — quem já renovou
// não cai em Renovação por causa do pacote antigo.
export function etapaPacienteAutomatica(
  p: Pick<PacienteFunil, "pacotes" | "sessoes">,
  agora: Date
): { etapa: EtapaPaciente; motivo: string | null } {
  const ativos = pacotesTratamento(p).filter((pc) => pc.status === "ATIVO");
  if (ativos.length === 0) return { etapa: "ENCERRADO", motivo: "sem pacote ativo" };

  const vigentes = ativos.filter((pc) => {
    const fim = fimValidade(pc);
    return sessoesRestantes(pc, p.sessoes) > 0 && !(fim && fim.getTime() <= agora.getTime());
  });
  if (vigentes.length === 0) {
    const vencido = ativos.find((pc) => sessoesRestantes(pc, p.sessoes) > 0);
    const fim = vencido ? fimValidade(vencido) : null;
    return { etapa: "ENCERRADO", motivo: fim ? `validade vencida em ${dataCurta(fim)}` : "sem sessões a realizar" };
  }

  const restantes = vigentes.reduce((n, pc) => n + sessoesRestantes(pc, p.sessoes), 0);
  // Validade só limita se todos os pacotes vigentes têm validade (um AVULSA
  // ou PERSONALIZADO vigente segue valendo pelas sessões).
  const fins = vigentes.map(fimValidade);
  const fimMax = fins.every((f) => f) ? maxData(...fins) : null;

  if (restantes <= SESSOES_AVISO_RENOVACAO) {
    return { etapa: "RENOVACAO", motivo: restantes === 1 ? "1 sessão restante" : `${restantes} sessões restantes` };
  }
  if (fimMax && fimMax.getTime() - agora.getTime() <= DIAS_AVISO_VALIDADE * DIA_MS) {
    return { etapa: "RENOVACAO", motivo: `validade até ${dataCurta(fimMax)}` };
  }
  return { etapa: "PACOTE_ATIVO", motivo: null };
}

// "Trimestral · 5/12": pacote de tratamento de referência (o vigente mais
// recente; senão o ativo mais recente; senão o mais recente), sessões
// consumidas / sessões não canceladas.
function pacoteReferencia(p: Pick<PacienteFunil, "pacotes" | "sessoes">, agora: Date): PacoteFunil | null {
  const trat = [...pacotesTratamento(p)].sort((a, b) => b.dataInicial.getTime() - a.dataInicial.getTime());
  const vigente = trat.find((pc) => {
    const fim = fimValidade(pc);
    return pc.status === "ATIVO" && sessoesRestantes(pc, p.sessoes) > 0 && !(fim && fim.getTime() <= agora.getTime());
  });
  return vigente ?? trat.find((pc) => pc.status === "ATIVO") ?? trat[0] ?? null;
}

export function resumoPlano(p: Pick<PacienteFunil, "pacotes" | "sessoes">, agora: Date): string {
  const r = resumoPacotePaciente(p, agora);
  return r ? `${r.tipo} · ${r.feitas}/${r.total}` : "Sem pacote";
}

// Pacote de referência (o mesmo do resumoPlano) para a IA do modo paciente
// (§10.22): sessões consumidas (REALIZADA e NAO_REALIZADA, ou seja, faltas
// contam), total não cancelado, sessões a realizar e fim da validade.
export function resumoPacotePaciente(
  p: Pick<PacienteFunil, "pacotes" | "sessoes">,
  agora: Date
): { tipo: string; feitas: number; total: number; restantes: number; validaAte: Date | null; ativo: boolean } | null {
  const ref = pacoteReferencia(p, agora);
  if (!ref) return null;
  const doPacote = p.sessoes.filter((s) => s.pacoteId === ref.id);
  return {
    tipo: tipoPacoteLabel(ref.tipo),
    feitas: doPacote.filter((s) => CONSUMIDAS.has(s.status)).length,
    total: doPacote.filter((s) => s.status !== "CANCELADA").length,
    restantes: sessoesRestantes(ref, p.sessoes),
    validaAte: fimValidade(ref),
    ativo: ref.status === "ATIVO",
  };
}

// Próxima sessão a realizar; sem ela, a última que não foi cancelada.
export function sessaoReferencia(
  p: Pick<PacienteFunil, "sessoes">,
  agora: Date
): { rotulo: "Próxima sessão" | "Última sessão"; data: Date } | null {
  let proxima: Date | null = null;
  let ultima: Date | null = null;
  for (const s of p.sessoes) {
    if (s.arquivada) continue;
    const t = s.inicio.getTime();
    if (t > agora.getTime() && A_REALIZAR.has(s.status)) {
      if (!proxima || t < proxima.getTime()) proxima = s.inicio;
    } else if (t <= agora.getTime() && s.status !== "CANCELADA") {
      if (!ultima || t > ultima.getTime()) ultima = s.inicio;
    }
  }
  if (proxima) return { rotulo: "Próxima sessão", data: proxima };
  if (ultima) return { rotulo: "Última sessão", data: ultima };
  return null;
}

// ---------------------------------------------------------------- leads

export function ultimaAtividadeLead(
  c: Pick<ConversaFunil, "ultimaEntradaEm" | "ultimaSaidaEm" | "ultimaMensagemEm">
): Date {
  return maxData(c.ultimaEntradaEm, c.ultimaSaidaEm) ?? c.ultimaMensagemEm;
}

// Coluna automática do lead, na ordem: avaliação futura > conversa encerrada
// (ENCERRAR / AGORA NÃO) > parada há mais de 30 dias > equipe > 1º contato.
export function etapaLeadAutomatica(params: {
  avaliacaoEm: Date | null;
  estado: string;
  humanoRespondeu: boolean;
  ultimaAtividadeEm: Date;
  agora: Date;
}): { etapa: EtapaLead; motivo: string | null } {
  if (params.avaliacaoEm) return { etapa: "AVALIACAO_AGENDADA", motivo: null };
  if (params.estado === "fechada") return { etapa: "PERDIDO", motivo: "conversa encerrada" };
  if (params.agora.getTime() - params.ultimaAtividadeEm.getTime() > DIAS_LEAD_PARADO * DIA_MS) {
    return { etapa: "PERDIDO", motivo: MOTIVO_LEAD_PARADO };
  }
  if (params.estado === "aguardando_humano" || params.humanoRespondeu) return { etapa: "AGUARDANDO_EQUIPE", motivo: null };
  return { etapa: "PRIMEIRO_CONTATO", motivo: null };
}

export function indexarPacientesPorTelefone(pacientes: PacienteFunil[]): Map<string, PacienteFunil[]> {
  const indice = new Map<string, PacienteFunil[]>();
  for (const p of pacientes) {
    const chave = chaveTelefoneFunil(p.telefone);
    if (!chave) continue;
    const lista = indice.get(chave) ?? [];
    lista.push(p);
    indice.set(chave, lista);
  }
  return indice;
}

// Paciente do lead: o pacienteId da conversa vem primeiro; senão o telefone.
// Mais de um paciente com o mesmo telefone: o que tem avaliação futura,
// depois o cadastrado mais recentemente.
export function casarPacienteDoLead(
  conversa: Pick<ConversaFunil, "pacienteId" | "telefone">,
  porId: Map<string, PacienteFunil>,
  porTelefone: Map<string, PacienteFunil[]>,
  agora: Date
): PacienteFunil | null {
  if (conversa.pacienteId) {
    const direto = porId.get(conversa.pacienteId);
    if (direto) return direto;
  }
  const chave = chaveTelefoneFunil(conversa.telefone);
  const candidatos = chave ? porTelefone.get(chave) ?? [] : [];
  if (candidatos.length === 0) return null;
  return [...candidatos].sort((a, b) => {
    const av = Number(Boolean(avaliacaoFutura(b, agora))) - Number(Boolean(avaliacaoFutura(a, agora)));
    return av !== 0 ? av : b.criadoEm.getTime() - a.criadoEm.getTime();
  })[0];
}

function origemLead(c: ConversaFunil, paciente: PacienteFunil | null): string {
  if (c.leadOrigem === "planilha") return c.leadCta ? `Planilha · ${c.leadCta}` : "Planilha";
  // Conversa aberta por nós (confirmação do dia, aviso de 30 min) para quem
  // só tem avaliação: a pessoa nunca escreveu.
  if (!c.ultimaEntradaEm && paciente) return ORIGEM_CADASTRADO_NA_AGENDA;
  return "Escreveu no WhatsApp";
}

function nomeLead(c: ConversaFunil, paciente: PacienteFunil | null): string {
  return c.leadNome?.trim() || c.contatoNome?.trim() || paciente?.nome || `+${c.telefone}`;
}

// ---------------------------------------------------------------- montagem

export function montarFunil(params: {
  conversas: ConversaFunil[];
  pacientes: PacienteFunil[];
  agora: Date;
}): { leads: CartaoFunil[]; pacientes: CartaoFunil[] } {
  const { conversas, pacientes, agora } = params;
  const porId = new Map(pacientes.map((p) => [p.id, p]));
  const porTelefone = indexarPacientesPorTelefone(pacientes);
  const comTratamento = new Set(pacientes.filter((p) => pacotesTratamento(p).length > 0).map((p) => p.id));

  const leads: CartaoFunil[] = [];
  const pacientesEmLeads = new Set<string>();

  for (const c of conversas) {
    const paciente = casarPacienteDoLead(c, porId, porTelefone, agora);
    // Virou paciente (tem pacote de tratamento): só aparece na faixa Pacientes.
    if (paciente && comTratamento.has(paciente.id)) continue;
    if (paciente) pacientesEmLeads.add(paciente.id);

    const ultimaAtividade = ultimaAtividadeLead(c);
    const manual = etapaManualValida(c, ultimoEventoLead(c, paciente), "leads");
    const auto = etapaLeadAutomatica({
      avaliacaoEm: paciente ? avaliacaoFutura(paciente, agora) : null,
      estado: c.estado,
      humanoRespondeu: c.humanoRespondeu,
      ultimaAtividadeEm: ultimaAtividade,
      agora,
    });
    const etapa = manual?.etapa ?? auto.etapa;
    leads.push({
      chave: `conversa:${c.id}`,
      alvo: "conversa",
      id: c.id,
      faixa: "leads",
      etapa,
      manual: Boolean(manual),
      motivo: manual ? manual.motivo : auto.motivo,
      nome: nomeLead(c, paciente),
      subtitulo: origemLead(c, paciente),
      rotuloData: "Última mensagem",
      data: ultimaAtividade.toISOString(),
      mensagemNova:
        etapa === "PERDIDO" &&
        Boolean(c.ultimaEntradaEm) &&
        (!c.ultimaSaidaEm || c.ultimaEntradaEm!.getTime() > c.ultimaSaidaEm.getTime()),
      pacienteId: paciente?.id ?? null,
      conversaId: c.id,
    });
  }

  // Paciente sem conversa LEAD, sem tratamento e com avaliação futura:
  // entra em Leads como "Cadastrado na agenda" (sem duplicar quem já veio
  // por uma conversa).
  for (const p of pacientes) {
    if (comTratamento.has(p.id) || pacientesEmLeads.has(p.id)) continue;
    const avaliacao = avaliacaoFutura(p, agora);
    if (!avaliacao) continue;
    const manual = etapaManualValida(p, ultimoEventoPaciente(p), "leads");
    leads.push({
      chave: `paciente:${p.id}`,
      alvo: "paciente",
      id: p.id,
      faixa: "leads",
      etapa: manual?.etapa ?? "AVALIACAO_AGENDADA",
      manual: Boolean(manual),
      motivo: manual?.motivo ?? null,
      nome: p.nome,
      subtitulo: ORIGEM_CADASTRADO_NA_AGENDA,
      rotuloData: "Avaliação",
      data: avaliacao.toISOString(),
      mensagemNova: false,
      pacienteId: p.id,
      conversaId: null,
    });
  }

  const cartoesPacientes: CartaoFunil[] = [];
  for (const p of pacientes) {
    if (!comTratamento.has(p.id)) continue;
    const manual = etapaManualValida(p, ultimoEventoPaciente(p), "pacientes");
    const auto = etapaPacienteAutomatica(p, agora);
    const ref = sessaoReferencia(p, agora);
    cartoesPacientes.push({
      chave: `paciente:${p.id}`,
      alvo: "paciente",
      id: p.id,
      faixa: "pacientes",
      etapa: manual?.etapa ?? auto.etapa,
      manual: Boolean(manual),
      motivo: manual ? manual.motivo : auto.motivo,
      nome: p.nome,
      subtitulo: resumoPlano(p, agora),
      rotuloData: ref?.rotulo ?? null,
      data: ref?.data.toISOString() ?? null,
      mensagemNova: false,
      pacienteId: p.id,
      conversaId: null,
    });
  }

  leads.sort((a, b) => (b.data ?? "").localeCompare(a.data ?? ""));
  cartoesPacientes.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  return { leads, pacientes: cartoesPacientes };
}

// Coluna que o cálculo daria a um cartão, ignorando a etapa manual — usada
// pelo PATCH: soltar na coluna automática limpa a etapa manual.
export function etapaAutomaticaDoCartao(
  cartao: Pick<CartaoFunil, "alvo" | "id" | "faixa">,
  dados: { conversas: ConversaFunil[]; pacientes: PacienteFunil[]; agora: Date }
): EtapaFunil | null {
  const semManual = <T extends EtapaManualGravada>(x: T): T => ({
    ...x,
    funilEtapaManual: null,
    funilMotivo: null,
    funilEtapaManualEm: null,
  });
  const conversas = dados.conversas.map((c) => (cartao.alvo === "conversa" && c.id === cartao.id ? semManual(c) : c));
  const pacientes = dados.pacientes.map((p) => (cartao.alvo === "paciente" && p.id === cartao.id ? semManual(p) : p));
  const funil = montarFunil({ conversas, pacientes, agora: dados.agora });
  const lista = cartao.faixa === "leads" ? funil.leads : funil.pacientes;
  return lista.find((c) => c.alvo === cartao.alvo && c.id === cartao.id)?.etapa ?? null;
}
