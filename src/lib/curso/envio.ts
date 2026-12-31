import { prisma } from "@/lib/prisma";
import { canalDeEnvioDaConversa, type CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";
import { enviarTemplateCorpo } from "@/lib/whatsapp/enviarMensagem";
import { gravarSaidaNaConversaDoPaciente } from "@/lib/whatsapp/historicoConsultorio";
import { PHONE_NUMBER_ID_CONSULTORIO } from "@/lib/whatsapp/lembrete30min";
import { enviarAvisoEquipe } from "@/lib/whatsapp/avisoEquipe";
import { registrarVendaNaPlanilha, textoEnviado } from "@/lib/curso/planilhaVendas";
import { enviarCompraParaMeta } from "@/lib/curso/conversoesMeta";
import { formatarTelefoneExibicao } from "@/lib/whatsapp/telefone";
import {
  MODELO_AULA,
  MODELO_COMPRA,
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

  if (aluno.pagoEm) {
    await enviarCompraParaMeta(
      { pedido: aluno.pedido, email: aluno.email, telefone: aluno.telefone, nome: aluno.nome, valorCentavos: aluno.valorCentavos, pagoEm: aluno.pagoEm },
      env
    );
  }

  await enviarAvisoEquipe(textoAvisoVenda(aluno, kiwify), env).catch((erro) =>
    console.error("[curso] falha no aviso de venda à equipe", String(erro))
  );

  if (aluno.compraConfirmadaEm || !cursoAtivo(env)) {
    await registrarVendaNaPlanilha(aluno, undefined, env);
    return;
  }
  const c = await canalDoCurso();
  if (!c) {
    await prisma.alunoCurso.update({ where: { id: aluno.id }, data: { ultimoErro: "canal do consultório não encontrado" } });
    await registrarVendaNaPlanilha(aluno, "Erro: canal do WhatsApp não encontrado", env);
    await avisarFalha(aluno, "a mensagem de compra não saiu (canal do WhatsApp não encontrado)", env);
    return;
  }
  await enviarCompraConfirmada(aluno, c, env);
}

// Aviso à equipe quando uma venda paga não completou alguma etapa.
export function textoAvisoFalha(a: { nome: string; pedido: string; telefone: string }, problema: string): string {
  return [
    "⚠️ Venda do Voz Exponencial com problema",
    `Pedido: ${a.pedido}`,
    `Nome: ${a.nome}`,
    `WhatsApp: ${formatarTelefoneExibicao(a.telefone)}`,
    `Problema: ${problema}.`,
    "O pagamento está confirmado. Confira e fale com o aluno.",
  ].join("\n");
}

async function avisarFalha(a: { nome: string; pedido: string; telefone: string }, problema: string, env: Env) {
  await enviarAvisoEquipe(textoAvisoFalha(a, problema), env).catch((erro) =>
    console.error("[curso] falha no aviso de problema à equipe", String(erro))
  );
}

type AlunoCompleto = NonNullable<Awaited<ReturnType<typeof prisma.alunoCurso.findUnique>>>;

// Modelo compra_confirmada_curso_voz (o mesmo do Apps Script da Appmax) e a
// coluna WhatsApp da planilha. Devolve se saiu.
async function enviarCompraConfirmada(aluno: AlunoCompleto, c: CanalCurso, env: Env): Promise<boolean> {
  const r = await enviarTemplateCorpo(aluno.telefone, MODELO_COMPRA, [primeiroNome(aluno.nome), aluno.pedido], c.canal);
  const agora = new Date();
  if (!r.sucesso) {
    console.error("[curso] FALHA na mensagem de compra", { pedido: aluno.pedido, erro: r.erro });
    await prisma.alunoCurso.update({ where: { id: aluno.id }, data: { ultimoErro: `compra: ${r.erro}` } });
    const naPlanilha = await registrarVendaNaPlanilha(aluno, `Erro: ${String(r.erro ?? "falha no envio").slice(0, 120)}`, env);
    // Só no primeiro erro: o cron tenta de novo todo dia e não repete o aviso.
    if (!aluno.ultimoErro?.startsWith("compra:")) {
      await avisarFalha(aluno, `a mensagem de compra no WhatsApp falhou (${String(r.erro ?? "erro").slice(0, 80)})${naPlanilha ? "" : " e a venda não entrou na planilha"}`, env);
    }
    return false;
  }
  await prisma.alunoCurso.update({
    where: { id: aluno.id },
    data: { compraConfirmadaEm: agora, ultimoAvisoEm: agora, ultimaAulaAvisada: 1, ultimoErro: null },
  });
  if (!(await registrarVendaNaPlanilha(aluno, textoEnviado(agora), env))) {
    await avisarFalha(aluno, "a venda não entrou na planilha (a mensagem de compra saiu)", env);
  }
  await gravarNoHistorico(
    c,
    aluno.telefone,
    r.waId,
    `[modelo ${MODELO_COMPRA}] Compra confirmada do Voz Exponencial (pedido ${aluno.pedido}). O acesso chega no e-mail.`,
    "curso_compra",
    r.wamid
  );
  return true;
}

export interface ResumoAulasCurso {
  ativo: boolean;
  candidatos: number;
  enviados: number;
  comprasReenviadas: number;
  falhas: { pedido: string; aula: number; erro: string }[];
}

// Cron diário: aviso da próxima aula de cada aluno pago. Também tenta de novo
// a mensagem de compra que falhou. Nunca lança.
export async function processarAulasCurso(agora: Date = new Date(), env: Env = process.env): Promise<ResumoAulasCurso> {
  const resumo: ResumoAulasCurso = { ativo: cursoAtivo(env), candidatos: 0, enviados: 0, comprasReenviadas: 0, falhas: [] };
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
    if (!aluno.compraConfirmadaEm) {
      if (await enviarCompraConfirmada(aluno, c, env)) resumo.comprasReenviadas++;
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
