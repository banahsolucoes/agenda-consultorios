-- AlterTable
ALTER TABLE "ConversaWhatsapp" ADD COLUMN     "contatoNome" TEXT,
ADD COLUMN     "funilEtapaManual" TEXT,
ADD COLUMN     "funilEtapaManualEm" TIMESTAMP(3),
ADD COLUMN     "funilMotivo" TEXT;

-- AlterTable
ALTER TABLE "Paciente" ADD COLUMN     "funilEtapaManual" TEXT,
ADD COLUMN     "funilEtapaManualEm" TIMESTAMP(3),
ADD COLUMN     "funilMotivo" TEXT;

