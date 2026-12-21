import { prisma } from "@/lib/prisma";
import { canalDeEnvioDaConversa, type CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";
import { enviarTemplateCorpo } from "@/lib/whatsapp/enviarMensagem";
import { gravarSaidaNaConversaDoPaciente } from "@/lib/whatsapp/historicoConsultorio";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import { enviarAvisoEquipe, variantesTelefone } from "@/lib/whatsapp/avisoEquipe";
import { formatarTelefoneExibicao } from "@/lib/whatsapp/telefone";
import {
  MODELO_AULA,
  MODELO_BOAS_VINDAS,
  TOTAL_AULAS,
  configCurso,
  cursoAtivo,
  parametrosAula,
  primeiroNome,
  proximaAulaParaAvisar,
} from "@/lib/curso/regras";

// Envios do curso Voz Exponencial (ARCHITECTURE.md §18). Os modelos estão na
// WABA do consultório, então tudo sai pelo CanalWhatsApp do consultório e fica
// no histórico da conversa LEAD desse canal (aparece no inbox).

type Env = Record<string, string | undefined>;

interface CanalCurso {
  canal: CanalWhatsAppResolvido;
  clinicaId: string;
  canalWhatsAppId: string;
}

async function canalDoCurso(): Promise<CanalCurso | null> {
  const registro = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId: PHONE_NUMBER_ID_CONSULTORIO },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
  if (!registro) {
    console.error("[curso] CanalWhatsApp do consultório não encontrado");
    return null;
  }
  return { canal: canalDeEnvioDaConversa(registro), clinicaId: registro.clinicaId, canalWhatsAppId: registro.id };
}

async function gravarNoHistorico(c: CanalCurso, telefone: string, waId: string | undefined, texto: string, tipo: string, wamid?: string) {
  try {
    await gravarSaidaNaConversaDoPaciente({
      clinicaId: c.clinicaId,
      canalWhatsAppId: c.canalWhatsAppId,
      pacienteId: null,
      telefones: [waId, telefone],
      texto,
      tipo,
      wamid: wamid ?? null,
      agendamentoId: null,
    });
  } catch (erro) {
    // Histórico é melhor esforço: a mensagem já saiu.
    console.error("[curso] falha ao gravar no histórico", { telefone, erro: String(erro) });
  }
}

// kiwify: "zap" = o Zap aceitou os dados; "falhou" = o Zap deu erro;
// "manual" = sem Zap configurado. Em todos os casos o aviso sai, para a equipe
// conferir ou liberar na mão (ex.: o Zap parou porque o plano venceu).
export function textoAvisoVenda(
  a: { nome: string; email: string; telefone: string },
  kiwify: "zap" | "falhou" | "manual" = "manual"
): string {
  const linhaKiwify = {
    zap: "Acesso enviado para a Kiwify pelo Zapier. Confira se o aluno aparece lá.",
    falhou: "O Zapier deu erro: libere o acesso na Kiwify com esse e-mail.",
    manual: "Libere o acesso na Kiwify com esse e-mail.",
  }[kiwify];
  return [
    "🎉 Nova venda do Voz Exponencial",
    `Nome: ${a.nome}`,
    `E-mail: ${a.email}`,
    `WhatsApp: ${formatarTelefoneExibicao(a.telefone)}`,
    linhaKiwify,
  ].join("\n");
}

// Depois do pagamento confirmado: boas-vindas, Kiwify (via webhook opcional)
// e aviso à equipe. Nunca lança.
export async function aposPagamentoConfirmado(alunoId: string, env: Env = process.env): Promise<void> {
  const aluno = await prisma.alunoCurso.findUnique({ where: { id: alunoId } });
  if (!aluno) return;

  // Kiwify não tem API pública de matrícula: se houver um Zap ("Webhooks by
  // Zapier" → Kiwify "Add Student to Members Area"), manda os dados para ele.
  const urlKiwify = env.CURSO_KIWIFY_WEBHOOK_URL?.trim();
  let kiwify: "zap" | "falhou" | "manual" = "manual";
  if (urlKiwify) {
    kiwify = "falhou";
    try {
      const r = await fetch(urlKiwify, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nome: aluno.nome, email: aluno.email, telefone: aluno.telefone, pedido: aluno.pedido }),
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) kiwify = "zap";
      else console.error("[curso] webhook da Kiwify respondeu erro", { status: r.status, pedido: aluno.pedido });
    } catch (erro) {
      console.error("[curso] falha ao chamar o webhook da Kiwify", { pedido: aluno.pedido, erro: String(erro) });
    }
  }

  await enviarAvisoEquipe(textoAvisoVenda(aluno, kiwify), env).catch((erro) =>
    console.error("[curso] falha no aviso de venda à equipe", String(erro))
  );

  if (aluno.boasVindasEnviadaEm || !cursoAtivo(env)) return;
  const c = await canalDoCurso();
  if (!c) {
    await prisma.alunoCurso.update({ where: { id: aluno.id }, data: { ultimoErro: "canal do consultório não encontrado" } });
    return;
  }
  await enviarBoasVindas(aluno, c);
}

// Modelo de boas-vindas (aula 1). Devolve se saiu.
async function enviarBoasVindas(
  aluno: { id: string; pedido: string; telefone: string },
  c: CanalCurso
): Promise<boolean> {
  const r = await enviarTemplateCorpo(aluno.telefone, MODELO_BOAS_VINDAS, [], c.canal);
  const agora = new Date();
  if (!r.sucesso) {
    console.error("[curso] FALHA na boas-vindas", { pedido: aluno.pedido, erro: r.erro });
    await prisma.alunoCurso.update({ where: { id: aluno.id }, data: { ultimoErro: `boas-vindas: ${r.erro}` } });
    return false;
  }
  await prisma.alunoCurso.update({
    where: { id: aluno.id },
    data: { boasVindasEnviadaEm: agora, ultimoAvisoEm: agora, ultimaAulaAvisada: 1, ultimoErro: null },
  });
  await gravarNoHistorico(
    c,
    aluno.telefone,
    r.waId,
    `[modelo ${MODELO_BOAS_VINDAS}] Boas-vindas ao Voz Exponencial, acesso liberado.`,
    "curso_boas_vindas",
    r.wamid
  );
  return true;
}

export interface ResumoAulasCurso {
  ativo: boolean;
  candidatos: number;
  enviados: number;
  boasVindasReenviadas: number;
  falhas: { pedido: string; aula: number; erro: string }[];
}

// Cron diário: aviso da próxima aula de cada aluno pago. Também tenta de novo
// a boas-vindas que falhou. Nunca lança.
export async function processarAulasCurso(agora: Date = new Date(), env: Env = process.env): Promise<ResumoAulasCurso> {
  const resumo: ResumoAulasCurso = { ativo: cursoAtivo(env), candidatos: 0, enviados: 0, boasVindasReenviadas: 0, falhas: [] };
  if (!resumo.ativo) return resumo;

  const alunos = await prisma.alunoCurso.findMany({
    where: { status: "PAGO", ultimaAulaAvisada: { lt: TOTAL_AULAS } },
    orderBy: { pagoEm: "asc" },
  });
  resumo.candidatos = alunos.length;
  if (alunos.length === 0) return resumo;

  const c = await canalDoCurso();
  if (!c) return { ...resumo, falhas: [{ pedido: "-", aula: 0, erro: "canal do consultório não encontrado" }] };
  const { linkAreaMembros } = configCurso(env);

  for (const aluno of alunos) {
    if (!aluno.boasVindasEnviadaEm) {
      if (await enviarBoasVindas(aluno, c)) resumo.boasVindasReenviadas++;
      continue;
    }
    const aula = proximaAulaParaAvisar(aluno, agora);
    if (aula === null) continue;

    // Reserva a aula antes de enviar: duas execuções ao mesmo tempo nunca
    // mandam a mesma aula duas vezes.
    const reservado = await prisma.alunoCurso.updateMany({
      where: { id: aluno.id, ultimaAulaAvisada: aluno.ultimaAulaAvisada },
      data: { ultimaAulaAvisada: aula, ultimoAvisoEm: agora },
    });
    if (reservado.count === 0) continue;

    const r = await enviarTemplateCorpo(aluno.telefone, MODELO_AULA, parametrosAula(aluno.nome, aula, linkAreaMembros), c.canal);
    if (!r.sucesso) {
      // Devolve a reserva: tenta de novo na próxima execução.
      await prisma.alunoCurso.update({
        where: { id: aluno.id },
        data: { ultimaAulaAvisada: aluno.ultimaAulaAvisada, ultimoErro: `aula ${aula}: ${r.erro}` },
      });
      resumo.falhas.push({ pedido: aluno.pedido, aula, erro: r.erro ?? "erro desconhecido" });
      continue;
    }
    await prisma.alunoCurso.update({ where: { id: aluno.id }, data: { ultimoErro: null } });
    await gravarNoHistorico(
      c,
      aluno.telefone,
      r.waId,
      `[modelo ${MODELO_AULA}] Oi, ${primeiroNome(aluno.nome)}! A Aula ${aula} do Voz Exponencial foi liberada: ${linkAreaMembros}`,
      "curso_aula",
      r.wamid
    );
    resumo.enviados++;
  }
  return resumo;
}

// Webhook do WhatsApp: telefone de aluno pago do curso não recebe IA de lead.
export async function ehAlunoDoCurso(telefone: string): Promise<boolean> {
  const aluno = await prisma.alunoCurso.findFirst({
    where: { status: "PAGO", telefone: { in: variantesTelefone(telefone) } },
    select: { id: true },
  });
  return aluno !== null;
}
