-- CreateEnum
CREATE TYPE "BoardVersionReason" AS ENUM ('MANUAL', 'AUTO', 'PRE_RESTORE', 'RESTORE');

-- CreateTable
CREATE TABLE "board_versions" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "created_by_id" UUID,
    "revision" INTEGER NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "reason" "BoardVersionReason" NOT NULL,
    "object_count" INTEGER NOT NULL,
    "snapshot_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "board_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "board_versions_document_id_created_at_idx" ON "board_versions"("document_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "board_versions_document_id_reason_created_at_idx" ON "board_versions"("document_id", "reason", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "board_versions" ADD CONSTRAINT "board_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "canvas_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_versions" ADD CONSTRAINT "board_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
