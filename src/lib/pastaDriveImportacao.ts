import { prisma } from "@/lib/prisma";
import { criarPastaPacienteDrive, extrairErroGoogle, obterDriveDaClinica } from "@/lib/google";
import { enfileirarPastaDrive } from "@/lib/sincronizacao";

// Teto por chamada ao Drive: uma chamada pendurada não pode segurar a
// resposta da importação.
const TIMEOUT_CHAMADA_MS = 10_000;

export type ResultadoPastasImportacao = {
  // Nomes cuja pasta falhou agora, mas entrou na fila de novas tentativas.
  naoCriadas: string[];
  // Nomes sem pasta e sem pedido na fila (falhou até enfileirar): ninguém
  // vai tentar de novo, a pasta precisa ser criada à mão.
  semNovaTentativa: string[];
  // Quantas ficaram para o outbox porque o tempo da requisição acabou.
  naFila: number;
  // "nome: HTTP código: mensagem", para o log de auditoria.
  detalhesErro: string[];
};

// Cria a pasta do Drive dos pacientes recém-criados pela importação. Ao
// contrário do cadastro manual (que só enfileira), chama o Google dentro da
// requisição, porque a tela precisa dizer quais pastas falharam. Depois de
// `prazoMs` (epoch) nenhuma chamada nova começa: o restante vai para o
// outbox (DRIVE_CRIAR_PASTA), o mesmo caminho do cadastro manual. Pasta que
// falhou também vai para o outbox, com o retry/limite que ele já tem. Nunca
// lança — os pacientes já estão gravados.
export async function criarPastasPacientesImportados(
  clinicaId: string,
  pacientes: { id: string; nome: string }[],
  prazoMs: number
): Promise<ResultadoPastasImportacao> {
  const resultado: ResultadoPastasImportacao = { naoCriadas: [], semNovaTentativa: [], naFila: 0, detalhesErro: [] };
  if (pacientes.length === 0) return resultado;

  const registrarFalha = async ({ id, nome }: { id: string; nome: string }, err: unknown) => {
    const { codigo, mensagem } = extrairErroGoogle(err);
    const naFila = await enfileirarPastaDrive(clinicaId, id);
    (naFila ? resultado.naoCriadas : resultado.semNovaTentativa).push(nome);
    resultado.detalhesErro.push(`${nome}: HTTP ${codigo}: ${mensagem}`);
  };

  let drive;
  let pastaRaizDriveId: string;
  try {
    const clinica = await prisma.clinica.findUnique({ where: { id: clinicaId } });
    // Clínica que não usa a pasta automática: nada a fazer nem a avisar
    // (mesma condição do cadastro manual).
    if (!clinica?.googleConectado || !clinica.pastaRaizDriveId) return resultado;
    pastaRaizDriveId = clinica.pastaRaizDriveId;
    drive = await obterDriveDaClinica(clinica);
    if (!drive) throw new Error("Google não conectado para a clínica");
  } catch (err) {
    console.error(`[importacao] Falha ao preparar o Drive (clínica ${clinicaId}):`, err);
    for (const paciente of pacientes) await registrarFalha(paciente, err);
    return resultado;
  }

  for (const paciente of pacientes) {
    if (Date.now() >= prazoMs) {
      if (await enfileirarPastaDrive(clinicaId, paciente.id)) resultado.naFila++;
      else resultado.semNovaTentativa.push(paciente.nome);
      continue;
    }

    try {
      const { pastaDriveUrl } = await criarPastaPacienteDrive(drive, pastaRaizDriveId, paciente.nome, clinicaId, {
        propagarErro: true,
        timeoutMs: TIMEOUT_CHAMADA_MS,
      });
      if (!pastaDriveUrl) throw new Error("Google não retornou a pasta criada no Drive");

      // pastaDriveUrl: null no where — nunca sobrescreve um link informado
      // por alguém enquanto a importação rodava.
      await prisma.paciente.updateMany({
        where: { id: paciente.id, clinicaId, pastaDriveUrl: null },
        data: { pastaDriveUrl },
      });
    } catch (err) {
      console.error(`[importacao] Pasta do Drive não criada para o paciente ${paciente.id}:`, err);
      await registrarFalha(paciente, err);
    }
  }

  return resultado;
}
