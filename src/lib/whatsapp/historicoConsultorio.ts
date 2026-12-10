import { prisma } from "@/lib/prisma";
import { variantesTelefone } from "@/lib/whatsapp/avisoEquipe";

// Grava uma saída automática (aviso de sala §10.23, sessão começando §10.25)
// na conversa LEAD do paciente no canal do consultório — a mesma em que o
// webhook grava as respostas dele, então o envio aparece no inbox junto da
// conversa e entra no contexto da IA do modo paciente. Procura pelos
// telefones dados (na ordem) e pelas formas com/sem o 9º dígito; não
// existindo, cria a conversa com o primeiro telefone. Pode lançar (banco):
// quem chama decide o que fazer.
export async function gravarSaidaNaConversaDoPaciente(p: {
  clinicaId: string;
  canalWhatsAppId: string;
  pacienteId: string | null;
  telefones: (string | null | undefined)[];
  texto: string;
  tipo: string;
  wamid: string | null;
  agendamentoId: string | null;
}): Promise<{ conversaId: string }> {
  const informados = [...new Set(p.telefones.filter((t): t is string => !!t))];
  if (informados.length === 0) throw new Error("nenhum telefone para gravar no histórico");
  const candidatos = [...new Set(informados.flatMap((t) => [t, ...variantesTelefone(t)]))];
  const base = { clinicaId: p.clinicaId, modo: "LEAD", canalWhatsAppId: p.canalWhatsAppId };
  const agora = new Date();

  const existentes = await prisma.conversaWhatsapp.findMany({
    where: { ...base, telefone: { in: candidatos } },
    select: { id: true, telefone: true },
  });
  // Prefere a do telefone informado primeiro (ex.: o da janela aberta).
  const conversa =
    informados.map((t) => existentes.find((c) => c.telefone === t)).find(Boolean) ?? existentes[0] ?? null;

  let conversaId: string;
  if (!conversa) {
    const criada = await prisma.conversaWhatsapp.create({
      data: { ...base, telefone: informados[0], pacienteId: p.pacienteId, janelaAbertaAte: null, ultimaMensagemEm: agora },
      select: { id: true },
    });
    conversaId = criada.id;
  } else {
    conversaId = conversa.id;
    await prisma.conversaWhatsapp.update({ where: { id: conversaId }, data: { ultimaMensagemEm: agora } });
  }
  await prisma.mensagemWhatsapp.create({
    data: {
      conversaId,
      direcao: "saida",
      texto: p.texto,
      tipo: p.tipo,
      respondidaPorIa: false,
      wamid: p.wamid,
      agendamentoId: p.agendamentoId,
    },
  });
  return { conversaId };
}
