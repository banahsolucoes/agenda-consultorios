// Etapas do Funil (ARCHITECTURE.md §16) — só constantes, tipos e rótulos, sem
// dependência de servidor: importado pela tela (FunilKanban) e por funil.ts.

export const ETAPAS_LEAD = ["PRIMEIRO_CONTATO", "AGUARDANDO_EQUIPE", "AVALIACAO_AGENDADA", "PERDIDO"] as const;
export const ETAPAS_PACIENTE = ["PACOTE_ATIVO", "RENOVACAO", "EM_ESPERA", "ENCERRADO"] as const;

export type EtapaLead = (typeof ETAPAS_LEAD)[number];
export type EtapaPaciente = (typeof ETAPAS_PACIENTE)[number];
export type EtapaFunil = EtapaLead | EtapaPaciente;
export type FaixaFunil = "leads" | "pacientes";

export const ROTULO_ETAPA: Record<EtapaFunil, string> = {
  PRIMEIRO_CONTATO: "1º contato",
  AGUARDANDO_EQUIPE: "Aguardando equipe",
  AVALIACAO_AGENDADA: "Avaliação agendada",
  PERDIDO: "Perdido",
  PACOTE_ATIVO: "Pacote ativo",
  RENOVACAO: "Renovação",
  EM_ESPERA: "Em espera",
  ENCERRADO: "Encerrado",
};

// Soltar o cartão nestas colunas pede o motivo (pode ficar vazio).
export const ETAPAS_COM_MOTIVO = new Set<EtapaFunil>(["PERDIDO", "EM_ESPERA"]);

export const MAX_CARACTERES_MOTIVO = 300;

export function etapaDaFaixa(faixa: FaixaFunil, etapa: string): boolean {
  return faixa === "leads"
    ? (ETAPAS_LEAD as readonly string[]).includes(etapa)
    : (ETAPAS_PACIENTE as readonly string[]).includes(etapa);
}

// Cartão como a API devolve (datas em ISO).
export interface CartaoFunil {
  chave: string; // "conversa:<id>" | "paciente:<id>" — único na tela
  alvo: "conversa" | "paciente"; // onde a etapa manual fica gravada
  id: string;
  faixa: FaixaFunil;
  etapa: EtapaFunil;
  manual: boolean; // etapa veio de arrastar (vale até um evento novo)
  motivo: string | null; // motivo manual ou automático (ex.: "sem resposta há 30 dias")
  nome: string;
  // Leads: origem ("Planilha · voz", "Escreveu no WhatsApp", "Cadastrado na agenda").
  // Pacientes: plano ("Trimestral · 5/12").
  subtitulo: string;
  rotuloData: string | null; // "Última mensagem" | "Avaliação" | "Próxima sessão" | "Última sessão"
  data: string | null;
  mensagemNova: boolean; // lead Perdido que escreveu depois da última saída
  pacienteId: string | null; // abre a ficha
  conversaId: string | null; // abre a inbox
}
