-- CreateTable
CREATE TABLE "canvas_op_batches" (
    "document_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "client_batch_id" UUID NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "document_revision" INTEGER NOT NULL,
    "accepted_count" INTEGER NOT NULL,
    "response_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "canvas_op_batches_pkey" PRIMARY KEY ("document_id", "actor_id", "client_batch_id")
);

-- CreateIndex
CREATE INDEX "canvas_op_batches_expires_at_idx" ON "canvas_op_batches"("expires_at");

-- AddForeignKey
ALTER TABLE "canvas_op_batches" ADD CONSTRAINT "canvas_op_batches_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "canvas_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "canvas_op_batches" ADD CONSTRAINT "canvas_op_batches_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
