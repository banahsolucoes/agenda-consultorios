-- Curso Voz Exponencial (ARCHITECTURE.md §18).
-- Idempotente: em 31/12/2026 a tabela pode ter sido criada à mão no SQL Editor
-- do Supabase (com este mesmo texto) antes do deploy; aí o `prisma migrate
-- deploy` só registra a migração, sem erro e sem `migrate resolve`.

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "StatusAlunoCurso" AS ENUM ('AGUARDANDO', 'PAGO', 'CANCELADO');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "AlunoCurso" (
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
CREATE UNIQUE INDEX IF NOT EXISTS "AlunoCurso_pedido_key" ON "AlunoCurso"("pedido");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AlunoCurso_status_idx" ON "AlunoCurso"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AlunoCurso_telefone_idx" ON "AlunoCurso"("telefone");

-- Dados pessoais: fecha a tabela para a API pública do Supabase (anon e
-- authenticated). O Prisma entra como o dono da tabela, que o RLS não barra.
ALTER TABLE "AlunoCurso" ENABLE ROW LEVEL SECURITY;
