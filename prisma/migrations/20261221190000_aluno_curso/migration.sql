-- CreateEnum
CREATE TYPE "StatusAlunoCurso" AS ENUM ('AGUARDANDO', 'PAGO', 'CANCELADO');

-- CreateTable
CREATE TABLE "AlunoCurso" (
    "id" TEXT NOT NULL,
    "nome" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "telefone" TEXT NOT NULL,
    "pedido" TEXT NOT NULL,
    "linkCheckout" TEXT,
    "status" "StatusAlunoCurso" NOT NULL DEFAULT 'AGUARDANDO',
    "valorCentavos" INTEGER NOT NULL,
    "origem" TEXT,
    "transacaoNsu" TEXT,
    "invoiceSlug" TEXT,
    "formaPagamento" TEXT,
    "parcelas" INTEGER,
    "valorPagoCentavos" INTEGER,
    "pagoEm" TIMESTAMP(3),
    "compraConfirmadaEm" TIMESTAMP(3),
    "ultimaAulaAvisada" INTEGER NOT NULL DEFAULT 0,
    "ultimoAvisoEm" TIMESTAMP(3),
    "ultimoErro" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AlunoCurso_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AlunoCurso_pedido_key" ON "AlunoCurso"("pedido");

-- CreateIndex
CREATE INDEX "AlunoCurso_status_idx" ON "AlunoCurso"("status");

-- CreateIndex
CREATE INDEX "AlunoCurso_telefone_idx" ON "AlunoCurso"("telefone");

