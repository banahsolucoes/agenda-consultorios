// src/lib/permissoes.ts
/**
 * Capacidades (permissões) do sistema.
 * Cada papel tem um conjunto de capacidades permitidas.
 */
export type Capacidade =
  | "gerirPacientes"
  | "excluirPaciente"
  | "operarAgenda"
  | "verConfiguracoes"
  | "editarConfiguracoes"
  | "gerirIntegracoes"
  | "gerirTiposAtendimento"
  | "gerirIdentidadeVisual"
  | "gerirUsuarios"
  | "criarClinica"
  | "verLog"
  | "gerirBilling"
  | "atenderWhatsapp"
  | "conectarWhatsapp"
  | "furarTravaSemanal"
  | "feriasColetivas"
  | "zerarConversaTeste";

/**
 * Papel do usuário no sistema.
 * Deve coincidir com o enum Papel do Prisma.
 */
export type Papel = "ADMIN" | "PROFISSIONAL" | "OPERADOR";

/**
 * Mapeamento de papéis para capacidades permitidas.
 * ADMIN: todas as capacidades.
 * PROFISSIONAL: tudo do OPERADOR + excluirPaciente, editarConfiguracoes,
 * gerirIdentidadeVisual, gerirIntegracoes = true; gerirUsuarios, criarClinica,
 * verLog, gerirBilling = false.
 * OPERADOR: gerirPacientes, operarAgenda, gerirTiposAtendimento = true; restante false.
 * conectarWhatsapp (Embedded Signup, 2026-11-06): só ADMIN.
 * furarTravaSemanal (2026-11-16): só ADMIN — permite forçar, com motivo,
 * uma operação que viola a cadência semanal do paciente (forcarCadencia).
 * feriasColetivas (2026-11-30): só ADMIN — empurrar em lote todas as sessões
 * a partir de uma data (e desfazer o último lote), ARCHITECTURE.md §17.
 * zerarConversaTeste (2026-12-10): só ADMIN — "Zerar conversa de teste" no
 * inbox, só para números de WHATSAPP_LEAD_TESTE_NUMEROS (§10.24).
 */
export const capacidadesPorPapel: Record<Papel, Record<Capacidade, boolean>> = {
  ADMIN: {
    gerirPacientes: true,
    excluirPaciente: true,
    operarAgenda: true,
    verConfiguracoes: true,
    editarConfiguracoes: true,
    gerirIntegracoes: true,
    gerirTiposAtendimento: true,
    gerirIdentidadeVisual: true,
    gerirUsuarios: true,
    criarClinica: true,
    verLog: true,
    gerirBilling: true,
    atenderWhatsapp: true,
    conectarWhatsapp: true,
    furarTravaSemanal: true,
    feriasColetivas: true,
    zerarConversaTeste: true,
  },
  PROFISSIONAL: {
    gerirPacientes: true,
    excluirPaciente: true,
    operarAgenda: true,
    verConfiguracoes: true,
    editarConfiguracoes: true,
    gerirIntegracoes: true,
    gerirTiposAtendimento: true,
    gerirIdentidadeVisual: true,
    gerirUsuarios: false,
    criarClinica: false,
    verLog: false,
    gerirBilling: false,
    atenderWhatsapp: true,
    conectarWhatsapp: false,
    furarTravaSemanal: false,
    feriasColetivas: false,
    zerarConversaTeste: false,
  },
  OPERADOR: {
    gerirPacientes: true,
    excluirPaciente: false,
    operarAgenda: true,
    verConfiguracoes: false,
    editarConfiguracoes: false,
    gerirIntegracoes: false,
    gerirTiposAtendimento: true,
    gerirIdentidadeVisual: false,
    gerirUsuarios: false,
    criarClinica: false,
    verLog: false,
    gerirBilling: false,
    atenderWhatsapp: true,
    conectarWhatsapp: false,
    furarTravaSemanal: false,
    feriasColetivas: false,
    zerarConversaTeste: false,
  },
};

/**
 * Verifica se um determinado papel tem uma dada capacidade.
 * @param papel Papel do usuário (ADMIN, PROFISSIONAL, OPERADOR)
 * @param capacidade Capacidade a ser verificada
 * @returns true se o papel tem a capacidade, false caso contrário
 */
export function pode(papel: Papel, capacidade: Capacidade): boolean {
  return capacidadesPorPapel[papel][capacidade];
}

/**
 * Erro lançado quando o usuário não possui aCapacidade necessária.
 */
export class PermissaoNegadaError extends Error {
  constructor(mensagem: string = "Acesso negado: permissão insuficiente") {
    super(mensagem);
    this.name = "PermissaoNegadaError";
  }
}

/**
 * Exige que o usuário tenha aCapacidade para continuar.
 * Lança PermissaoNegadaError se não tiver.
 * @param papel Papel do usuário logado
 * @param capacidade Capacidade necessária
 */
export function exigirPermissao(papel: Papel, capacidade: Capacidade): void {
  if (!pode(papel, capacidade)) {
    throw new PermissaoNegadaError(
      `Permissão negada: necessária a capacidade "${capacidade}"`
    );
  }
}
