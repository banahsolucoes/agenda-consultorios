import { prisma } from "@/lib/prisma";
import { canalDeEnvioDaConversa, type CanalWhatsAppResolvido } from "@/lib/whatsapp/canal";

// Canal pelo qual o inbox responde uma conversa (§10.15): conversa de um
// CanalWhatsApp sai pelo phoneNumberId/accessToken dele; sem canal, pelo número
// da agenda (envs). O accessToken nunca sai deste objeto para log ou resposta.
export async function canalDeEnvio(conversa: { canalWhatsAppId: string | null }): Promise<CanalWhatsAppResolvido> {
  if (!conversa.canalWhatsAppId) return { tipo: "AGENDA" };
  const registro = await prisma.canalWhatsApp.findUnique({
    where: { id: conversa.canalWhatsAppId },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true },
  });
  // A FK é ON DELETE SET NULL, então registro ausente aqui só numa corrida com
  // a remoção do canal; nesse caso cai no número da agenda, como a conversa
  // passaria a indicar.
  return canalDeEnvioDaConversa(registro);
}
