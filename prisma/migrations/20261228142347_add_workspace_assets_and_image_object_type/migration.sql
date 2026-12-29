-- AlterEnum
ALTER TYPE "CanvasObjectType" ADD VALUE 'IMAGE';

-- CreateTable
CREATE TABLE "workspace_assets" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "uploaded_by_id" UUID,
    "storage_key" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(64) NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "original_name" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workspace_assets_storage_key_key" ON "workspace_assets"("storage_key");

-- CreateIndex
CREATE INDEX "workspace_assets_workspace_id_idx" ON "workspace_assets"("workspace_id");

-- AddForeignKey
ALTER TABLE "workspace_assets" ADD CONSTRAINT "workspace_assets_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_assets" ADD CONSTRAINT "workspace_assets_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
