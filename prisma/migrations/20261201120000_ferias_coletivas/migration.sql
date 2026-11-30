-- AlterTable
ALTER TABLE "Pacote" ADD COLUMN     "validadeExtraDias" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "FeriasColetivas" (
    "id" TEXT NOT NULL,
    "clinicaId" TEXT NOT NULL,
    "usuarioId" TEXT,
    "aPartirDe" TIMESTAMP(3) NOT NULL,
    "semanas" INTEGER NOT NULL,
    "incluiuMentoria" BOOLEAN NOT NULL DEFAULT false,
    "totalSessoes" INTEGER NOT NULL,
    "totalPacientes" INTEGER NOT NULL,
    "aplicadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "desfeitoEm" TIMESTAMP(3),
    "desfeitoPorId" TEXT,

    CONSTRAINT "FeriasColetivas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeriasColetivasSessao" (
    "id" TEXT NOT NULL,
    "feriasId" TEXT NOT NULL,
    "agendamentoId" TEXT NOT NULL,
    "inicioAntes" TIMESTAMP(3) NOT NULL,
    "inicioDepois" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeriasColetivasSessao_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeriasColetivasPacote" (
    "feriasId" TEXT NOT NULL,
    "pacoteId" TEXT NOT NULL,
    "diasAdicionados" INTEGER NOT NULL,

    CONSTRAINT "FeriasColetivasPacote_pkey" PRIMARY KEY ("feriasId","pacoteId")
);

-- CreateIndex
CREATE INDEX "FeriasColetivas_clinicaId_aplicadoEm_idx" ON "FeriasColetivas"("clinicaId", "aplicadoEm");

-- CreateIndex
CREATE INDEX "FeriasColetivasSessao_feriasId_idx" ON "FeriasColetivasSessao"("feriasId");

-- CreateIndex
CREATE INDEX "FeriasColetivasSessao_agendamentoId_idx" ON "FeriasColetivasSessao"("agendamentoId");

-- AddForeignKey
ALTER TABLE "FeriasColetivas" ADD CONSTRAINT "FeriasColetivas_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "Clinica"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeriasColetivas" ADD CONSTRAINT "FeriasColetivas_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeriasColetivas" ADD CONSTRAINT "FeriasColetivas_desfeitoPorId_fkey" FOREIGN KEY ("desfeitoPorId") REFERENCES "Usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeriasColetivasSessao" ADD CONSTRAINT "FeriasColetivasSessao_feriasId_fkey" FOREIGN KEY ("feriasId") REFERENCES "FeriasColetivas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeriasColetivasSessao" ADD CONSTRAINT "FeriasColetivasSessao_agendamentoId_fkey" FOREIGN KEY ("agendamentoId") REFERENCES "Agendamento"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeriasColetivasPacote" ADD CONSTRAINT "FeriasColetivasPacote_feriasId_fkey" FOREIGN KEY ("feriasId") REFERENCES "FeriasColetivas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeriasColetivasPacote" ADD CONSTRAINT "FeriasColetivasPacote_pacoteId_fkey" FOREIGN KEY ("pacoteId") REFERENCES "Pacote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

