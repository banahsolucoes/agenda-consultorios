-- AlterTable
ALTER TABLE "Agendamento" ADD COLUMN     "confirmacaoDiaEnviadaEm" TIMESTAMP(3),
ADD COLUMN     "confirmacaoDiaResposta" TEXT,
ADD COLUMN     "confirmacaoDiaRespostaEm" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MensagemWhatsapp" ADD COLUMN     "agendamentoId" TEXT;

-- CreateIndex
CREATE INDEX "MensagemWhatsapp_agendamentoId_idx" ON "MensagemWhatsapp"("agendamentoId");

-- AddForeignKey
ALTER TABLE "MensagemWhatsapp" ADD CONSTRAINT "MensagemWhatsapp_agendamentoId_fkey" FOREIGN KEY ("agendamentoId") REFERENCES "Agendamento"("id") ON DELETE SET NULL ON UPDATE CASCADE;

