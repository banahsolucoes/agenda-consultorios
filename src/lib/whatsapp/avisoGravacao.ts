import { primeiroNome } from "@/lib/templatesMensagem";
import { criarDataSP, formatarDataCurtaSP } from "@/lib/timezone";
import { ehNumeroTesteLead } from "@/lib/whatsapp/canal";

// Aviso "gravação disponível" (ARCHITECTURE.md §10.26): o Apps Script da conta
// Google da Pâmela move a gravação/transcrição do Meet para a pasta da
// paciente no Drive e chama POST /api/gravacao-movida; o sistema avisa a
// paciente pelo número do consultório. Regras puras, sem Prisma, testadas em
// avisoGravacao.test.ts. A orquestração fica em avisoGravacaoEnvio.ts.

// Modelo de Utilidade (pt_BR), sempre usado (a conversa costuma estar
// fechada), a qualquer hora. Corpo: {{1}} primeiro nome, {{2}} "7/12" ou
// "de Avaliação", {{3}} "15/12". Botão URL dinâmica "Acessar minha pasta" →
// https://drive.google.com/drive/folders/{{1}} ({{1}} = id da pasta).
export const TEMPLATE_AVISO_GRAVACAO = "aviso_gravacao_disponivel";
// Igual ao corpo enviado à Meta (em análise), para o histórico gravar o que a
// paciente vê; inclusive o espaço antes da última quebra.
export const TEXTO_MODELO_AVISO_GRAVACAO =
  "Olá, {{1}}! 😊\n\nA gravação da sua sessão {{2}}, do dia {{3}}, já está disponível na sua pasta.\nÉ só clicar no botão abaixo para acessar. \n👇🏻👇🏻👇🏻";
export const URL_PASTA_DRIVE = "https://drive.google.com/drive/folders/";

// MensagemWhatsapp.tipo: saída automática (TIPOS_SAIDA_AUTOMATICA), nunca
// conta como "equipe escreveu" nem cala a IA.
export const TIPO_MENSAGEM_AVISO_GRAVACAO = "aviso_gravacao";

// LogAuditoria.acao
export const LOG_AVISO_GRAVACAO_NAO_ENCONTRADA = "WHATSAPP_AVISO_GRAVACAO_NAO_ENCONTRADA";
export const LOG_AVISO_GRAVACAO_SIMULADO = "WHATSAPP_AVISO_GRAVACAO_SIMULADO";
export const LOG_AVISO_GRAVACAO_NAO_ENVIADO = "WHATSAPP_AVISO_GRAVACAO_NAO_ENVIADO";
export const LOG_AVISO_GRAVACAO_ENVIADO = "WHATSAPP_AVISO_GRAVACAO_ENVIADO";

const MINUTO_MS = 60 * 1000;
// Sem horário legível no nome do arquivo: a sessão gravada começa entre 3h
// antes e 30 min depois de dataHoraGravacao (o Apps Script pode mandar o
// início da gravação ou a criação do arquivo, que sai depois do fim da
// reunião).
export const JANELA_GRAVACAO_ANTES_MIN = 180;
export const JANELA_GRAVACAO_DEPOIS_MIN = 30;
// Com o horário do nome do arquivo (início da gravação, mais preciso): a
// sessão começa entre 90 min antes (gravação ligada com atraso) e 30 min
// depois (gravação ligada antes do horário).
export const JANELA_NOME_ARQUIVO_ANTES_MIN = 90;
export const JANELA_NOME_ARQUIVO_DEPOIS_MIN = 30;

// Travas por env. ATIVO: só "true" liga (ausente = só registra o que teria
// enviado). SOMENTE_TESTE: só "false" libera para todas (ausente = só os
// números de WHATSAPP_LEAD_TESTE_NUMEROS).
export function flagsAvisoGravacao(env: Record<string, string | undefined>): { ativo: boolean; somenteTeste: boolean } {
  return {
    ativo: env.WHATSAPP_AVISO_GRAVACAO_ATIVO === "true",
    somenteTeste: env.WHATSAPP_AVISO_GRAVACAO_SOMENTE_TESTE !== "false",
  };
}

export function destinatarioPermitidoAvisoGravacao(
  telefone: string,
  somenteTeste: boolean,
  numerosTeste: Set<string>
): boolean {
  return !somenteTeste || ehNumeroTesteLead(telefone, numerosTeste);
}

// Id de pasta do Drive (o que vai no botão): letras, números, _ e -.
export function pastaIdValido(pastaId: string): boolean {
  return /^[A-Za-z0-9_-]{10,}$/.test(pastaId);
}

// Id da pasta a partir de Paciente.pastaDriveUrl. Formatos cadastrados:
// .../drive/folders/<id>[?usp=...] e .../open?id=<id>&usp=drive_fs.
export function extrairPastaIdDrive(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(url) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(url);
  return m ? m[1] : null;
}

// Início da gravação escrito pelo Meet no nome do arquivo. No Drive "/" e ":"
// viram espaço: "Amanda Ribeiro (5 12) ✅ - 2026 12 15 11 49 GMT-03 00 -
// Recording" = 15/12/2026 11:49 -03:00. Aceita também "2026/12/15 11:49
// GMT-03:00" e "2026-12-15 11:49". Sem fuso → horário de São Paulo. Data ou
// hora impossível → null.
export function horarioNoNomeArquivo(nomeArquivo: string): Date | null {
  const m =
    /(?<!\d)(\d{4})[\s/.-](\d{1,2})[\s/.-](\d{1,2})(?:\s+|\s*T\s*)(\d{1,2})[\s:h](\d{2})(?!\d)(?:\s*GMT\s*([+-])\s*(\d{1,2})(?:[\s:]?(\d{2}))?)?/i.exec(
      nomeArquivo
    );
  if (!m) return null;
  const [ano, mes, dia, hora, minuto] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31 || hora > 23 || minuto > 59) return null;
  let data: Date;
  if (m[6]) {
    const offsetMin = (m[6] === "-" ? -1 : 1) * (Number(m[7]) * 60 + Number(m[8] ?? 0));
    data = new Date(Date.UTC(ano, mes - 1, dia, hora, minuto) - offsetMin * MINUTO_MS);
  } else {
    data = criarDataSP(ano, mes, dia, hora, minuto);
  }
  // Date.UTC "conserta" 31/02 para março: confere que o dia não mudou.
  const conferencia = new Date(Date.UTC(ano, mes - 1, dia));
  if (conferencia.getUTCMonth() !== mes - 1 || conferencia.getUTCDate() !== dia) return null;
  return data;
}

export type OrigemHorarioGravacao = "nome_arquivo" | "dataHoraGravacao";

// Janela em que a sessão gravada deve ter começado: pelo horário do nome do
// arquivo quando dá para ler; senão por dataHoraGravacao.
export function janelaGravacao(
  dataHoraGravacao: Date,
  nomeArquivo = ""
): { inicio: Date; fim: Date; origem: OrigemHorarioGravacao } {
  const doNome = horarioNoNomeArquivo(nomeArquivo);
  if (doNome) {
    return {
      inicio: new Date(doNome.getTime() - JANELA_NOME_ARQUIVO_ANTES_MIN * MINUTO_MS),
      fim: new Date(doNome.getTime() + JANELA_NOME_ARQUIVO_DEPOIS_MIN * MINUTO_MS),
      origem: "nome_arquivo",
    };
  }
  return {
    inicio: new Date(dataHoraGravacao.getTime() - JANELA_GRAVACAO_ANTES_MIN * MINUTO_MS),
    fim: new Date(dataHoraGravacao.getTime() + JANELA_GRAVACAO_DEPOIS_MIN * MINUTO_MS),
    origem: "dataHoraGravacao",
  };
}

export interface SessaoGravada {
  id: string;
  inicio: Date;
  numeroSessao: number | null;
  totalPacote: number | null;
  avisoGravacaoEnviadoEm: Date | null;
  paciente: { nome: string; telefone: string | null } | null;
  tipoSessao: { nome: string; ehAtendimentoUnico: boolean } | null;
}

function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// "N/T" no nome do arquivo, como o título do evento escreve: "(7/12)". No
// Drive a "/" vira espaço: "(5 12)". Aceita também outras barras e "_".
// Sem número → null.
export function numeroNoNomeArquivo(nomeArquivo: string): { numero: number; total: number } | null {
  const m = /\(\s*(\d{1,3})(?:\s*[/∕⁄_\\-]\s*|\s+)(\d{1,3})\s*\)/.exec(nomeArquivo);
  return m ? { numero: Number(m[1]), total: Number(m[2]) } : null;
}

// Conferência do nome do arquivo com a sessão achada pela pasta + horário.
// O título do evento é "{Nome Sobrenome} (N/T)" ou "{Nome Sobrenome} - {Tipo}"
// (formatarTituloAgendamento), com finais opcionais (" ✅", " — Realizada",
// " — Não realizada", " — Reagendada") que aqui não importam: confere só o
// primeiro nome (palavra inteira, sem acento/caixa) e, se o arquivo tiver
// "(N/T)", que seja o da sessão.
export function nomeArquivoConfereComSessao(nomeArquivo: string, sessao: SessaoGravada): boolean {
  const nome = normalizar(primeiroNome(sessao.paciente?.nome ?? ""));
  if (!nome) return false;
  const palavras = normalizar(nomeArquivo).split(/[^a-z0-9]+/);
  if (!palavras.includes(nome)) return false;
  const doArquivo = numeroNoNomeArquivo(nomeArquivo);
  if (!doArquivo) return true;
  return doArquivo.numero === sessao.numeroSessao && doArquivo.total === sessao.totalPacote;
}

export type MotivoSessaoNaoEncontrada = "pasta_sem_paciente" | "nenhuma_sessao" | "nome_nao_confere" | "mais_de_uma_sessao";

// Das sessões das pacientes da pasta dentro da janela, as que conferem com o
// nome do arquivo. Exatamente uma → é ela; zero ou mais de uma → não envia.
export function escolherSessaoGravada<T extends SessaoGravada>(
  sessoes: T[],
  nomeArquivo: string
): { sessao: T } | { motivo: MotivoSessaoNaoEncontrada; quantidade: number } {
  if (sessoes.length === 0) return { motivo: "nenhuma_sessao", quantidade: 0 };
  const conferidas = sessoes.filter((s) => nomeArquivoConfereComSessao(nomeArquivo, s));
  if (conferidas.length === 1) return { sessao: conferidas[0] };
  if (conferidas.length === 0) return { motivo: "nome_nao_confere", quantidade: sessoes.length };
  return { motivo: "mais_de_uma_sessao", quantidade: conferidas.length };
}

// {{2}} do corpo, igual ao card da agenda (textoLinhaBlocoAgenda): atendimento
// único com nome de tipo → "de {Tipo}"; pacote → "N/T". Sessão sem pacote
// (numeração vazia) também vira "de {Tipo}". Sem nenhum dos dois → null.
export function rotuloSessaoGravada(sessao: SessaoGravada): string | null {
  const tipo = sessao.tipoSessao?.nome?.trim();
  if (sessao.tipoSessao?.ehAtendimentoUnico && tipo) return `de ${tipo}`;
  if (sessao.numeroSessao != null && sessao.totalPacote != null) return `${sessao.numeroSessao}/${sessao.totalPacote}`;
  return tipo ? `de ${tipo}` : null;
}

export interface PlanoAvisoGravacao {
  nomeTemplate: string;
  parametros: [string, string, string];
  sufixoBotaoUrl: string;
  texto: string; // gravado no histórico e no log do modo desligado
}

export function planejarAvisoGravacao(sessao: SessaoGravada, pastaId: string): PlanoAvisoGravacao | null {
  const nome = primeiroNome(sessao.paciente?.nome ?? "");
  const rotulo = rotuloSessaoGravada(sessao);
  if (!nome || !rotulo || !pastaIdValido(pastaId)) return null;
  const parametros: [string, string, string] = [nome, rotulo, formatarDataCurtaSP(sessao.inicio)];
  const texto = parametros.reduce((t, valor, i) => t.replaceAll(`{{${i + 1}}}`, valor), TEXTO_MODELO_AVISO_GRAVACAO);
  return {
    nomeTemplate: TEMPLATE_AVISO_GRAVACAO,
    parametros,
    sufixoBotaoUrl: pastaId,
    texto: `${texto}\n[botão Acessar minha pasta: ${URL_PASTA_DRIVE}${pastaId}]`,
  };
}
