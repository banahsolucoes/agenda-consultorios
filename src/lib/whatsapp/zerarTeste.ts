import { pode, type Papel } from "@/lib/permissoes";
import { ehNumeroTesteLead, parseNumerosTeste } from "@/lib/whatsapp/canal";

// "Zerar conversa de teste" (ARCHITECTURE.md §10.24). Regras puras, testadas
// em zerarTeste.test.ts. A rota é POST /api/whatsapp/conversas/[id]/zerar-teste.
//
// Zerar não apaga nada: volta o estado para "aberta" (o que também desfaz um
// encaminhamento pendente) e grava zeradoEm. A partir daí as travas das IAs
// ("equipe escreveu nas últimas 24h", encaminhamento pendente) e o histórico
// enviado à IA só olham mensagens de zeradoEm em diante.

export const LOG_ZERAR_CONVERSA_TESTE = "WHATSAPP_ZERAR_CONVERSA_TESTE";

// Só ADMIN e só número de WHATSAPP_LEAD_TESTE_NUMEROS. Qualquer outro número
// nunca pode ser zerado, seja qual for o papel.
export function podeZerarConversaTeste(p: {
  papel: Papel;
  telefone: string;
  env: Record<string, string | undefined>;
}): boolean {
  if (!pode(p.papel, "zerarConversaTeste")) return false;
  return ehNumeroTesteLead(p.telefone, parseNumerosTeste(p.env.WHATSAPP_LEAD_TESTE_NUMEROS));
}

export function dadosZerarConversa(agora: Date): { estado: "aberta"; zeradoEm: Date } {
  return { estado: "aberta", zeradoEm: agora };
}

// Mensagens que contam depois de um reset (todas, se nunca foi zerada).
export function desdeZerado<T extends { criadoEm: Date }>(mensagens: T[], zeradoEm: Date | null | undefined): T[] {
  if (!zeradoEm) return mensagens;
  return mensagens.filter((m) => m.criadoEm.getTime() >= zeradoEm.getTime());
}

// Início da janela "equipe escreveu nas últimas 24h": o mais recente entre
// agora − janela e o reset.
export function inicioJanelaHumano(agora: Date, janelaMs: number, zeradoEm: Date | null | undefined): Date {
  const limite = agora.getTime() - janelaMs;
  return new Date(zeradoEm ? Math.max(limite, zeradoEm.getTime()) : limite);
}
