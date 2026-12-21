import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { TIPOS_ENTRADA_SEM_RESPOSTA } from "@/lib/ia/leadRegras";

// Fila de resposta das IAs lead e paciente (2026-12-21, ARCHITECTURE.md
// §10.33). Garante uma resposta por vez em cada conversa, e só depois que a
// pessoa parou de escrever:
//   1. espera (WHATSAPP_IA_ESPERA_SEGUNDOS) e desiste se chegou mensagem mais
//      nova da pessoa: o processamento da mais nova é que responde, lendo todas;
//   2. trava da conversa (ConversaWhatsapp.iaProcessandoEm/Por). Ocupada → espera
//      a vez (quem está respondendo para no próximo balão, item 3);
//   3. antes de cada balão, quem responde confere se chegou mensagem nova
//      (chegouMensagemNova); se chegou, não manda o resto e solta a trava.

export const CONFIG_FILA = {
  // Trava com mais que isso é de um processamento que morreu (maxDuration 300 s).
  travaExpiraMs: 6 * 60 * 1000,
  // Quanto quem chegou depois espera a trava ficar livre, e de quanto em quanto confere.
  // 90 s: quem está respondendo para no próximo balão (IA até ~41 s + um balão
  // até ~14 s); menor que antes (120 s) para caber com os balões separados (§10.34).
  esperaTravaMaxMs: 90_000,
  intervaloTravaMs: 2000,
};

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface EntradaMarco {
  id: string;
}

// Última mensagem da pessoa que pede resposta (edição antiga e mensagem apagada
// não contam), na mesma ordem do histórico.
export async function ultimaEntradaQueDispara(conversaId: string): Promise<EntradaMarco | null> {
  return prisma.mensagemWhatsapp.findFirst({
    where: { conversaId, direcao: "entrada", tipo: { notIn: [...TIPOS_ENTRADA_SEM_RESPOSTA] } },
    orderBy: [{ criadoEm: "desc" }, { id: "desc" }],
    select: { id: true },
  });
}

// Chegou mensagem da pessoa depois da última que esta resposta leu?
export async function chegouMensagemNova(conversaId: string, ultimaLidaId: string | null): Promise<boolean> {
  const ultima = await ultimaEntradaQueDispara(conversaId);
  return Boolean(ultima && ultima.id !== ultimaLidaId);
}

async function tentarTrava(conversaId: string, dono: string): Promise<boolean> {
  const agora = new Date();
  const r = await prisma.conversaWhatsapp.updateMany({
    where: {
      id: conversaId,
      OR: [{ iaProcessandoEm: null }, { iaProcessandoEm: { lt: new Date(agora.getTime() - CONFIG_FILA.travaExpiraMs) } }],
    },
    data: { iaProcessandoEm: agora, iaProcessandoPor: dono },
  });
  return r.count === 1;
}

export async function liberarTrava(conversaId: string, dono: string): Promise<void> {
  await prisma.conversaWhatsapp
    .updateMany({ where: { id: conversaId, iaProcessandoPor: dono }, data: { iaProcessandoEm: null, iaProcessandoPor: null } })
    .catch((e) => console.error("[fila ia] falha ao soltar a trava", { conversaId, erro: String(e?.message ?? e) }));
}

export type DesistenciaFila = "mensagem_mais_nova" | "trava_ocupada";

// Passos 1 e 2. Devolve o dono da trava (soltar com liberarTrava no finally) ou
// o motivo de não responder.
export async function aguardarVezDeResponder(p: {
  conversaId: string;
  mensagemId: string;
  esperaMs: number;
}): Promise<{ dono: string } | { desistiu: DesistenciaFila }> {
  await esperar(p.esperaMs);
  const dono = randomUUID();
  const inicio = Date.now();
  for (;;) {
    const ultima = await ultimaEntradaQueDispara(p.conversaId);
    if (ultima?.id !== p.mensagemId) return { desistiu: "mensagem_mais_nova" };
    if (await tentarTrava(p.conversaId, dono)) return { dono };
    if (Date.now() - inicio >= CONFIG_FILA.esperaTravaMaxMs) return { desistiu: "trava_ocupada" };
    await esperar(CONFIG_FILA.intervaloTravaMs);
  }
}

// Id da última entrada que dispara resposta numa lista em ordem cronológica:
// o "marco" do que esta resposta leu.
export function ultimaEntradaLida(mensagens: { id?: string; direcao: string; tipo?: string | null }[]): string | null {
  for (let i = mensagens.length - 1; i >= 0; i--) {
    const m = mensagens[i];
    if (m.direcao === "entrada" && !TIPOS_ENTRADA_SEM_RESPOSTA.has(m.tipo ?? "")) return m.id ?? null;
  }
  return null;
}
