-- AlterTable
ALTER TABLE "Agendamento" ADD COLUMN     "linkMeetEnviadoEm" TIMESTAMP(3),
ADD COLUMN     "linkMeetEnvioPrevistoEm" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Agendamento_linkMeetEnvioPrevistoEm_idx" ON "Agendamento"("linkMeetEnvioPrevistoEm");
