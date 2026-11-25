-- CreateEnum
CREATE TYPE "AuditStatus" AS ENUM ('DRAFT', 'APPROVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CountSource" AS ENUM ('MANUAL', 'VOICE');

-- AlterEnum
ALTER TYPE "MovementType" ADD VALUE 'AUDIT_ADJUSTMENT';

-- AlterEnum
ALTER TYPE "TransactionType" ADD VALUE 'STOCK_ADJUSTMENT';

-- CreateTable
CREATE TABLE "stock_audits" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "godownId" TEXT NOT NULL,
    "status" "AuditStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "adjustmentTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_audit_lines" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "countedQuantity" DECIMAL(14,3) NOT NULL,
    "countedUnitId" TEXT NOT NULL,
    "countedBase" DECIMAL(14,3) NOT NULL,
    "expectedBase" DECIMAL(14,3) NOT NULL,
    "varianceBase" DECIMAL(14,3) NOT NULL,
    "source" "CountSource" NOT NULL DEFAULT 'MANUAL',
    "voiceText" TEXT,
    "countedById" TEXT NOT NULL,
    "countedAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,
    "balanceBefore" DECIMAL(14,3),
    "balanceAfter" DECIMAL(14,3),

    CONSTRAINT "stock_audit_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_audits_businessId_godownId_status_idx" ON "stock_audits"("businessId", "godownId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "stock_audits_businessId_id_key" ON "stock_audits"("businessId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_audits_businessId_adjustmentTransactionId_key" ON "stock_audits"("businessId", "adjustmentTransactionId");

-- CreateIndex
CREATE INDEX "stock_audit_lines_businessId_itemId_idx" ON "stock_audit_lines"("businessId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX "stock_audit_lines_auditId_itemId_key" ON "stock_audit_lines"("auditId", "itemId");

-- AddForeignKey
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_businessId_godownId_fkey" FOREIGN KEY ("businessId", "godownId") REFERENCES "godowns"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audits" ADD CONSTRAINT "stock_audits_businessId_adjustmentTransactionId_fkey" FOREIGN KEY ("businessId", "adjustmentTransactionId") REFERENCES "transactions"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_businessId_auditId_fkey" FOREIGN KEY ("businessId", "auditId") REFERENCES "stock_audits"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_businessId_itemId_fkey" FOREIGN KEY ("businessId", "itemId") REFERENCES "items"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_businessId_countedUnitId_fkey" FOREIGN KEY ("businessId", "countedUnitId") REFERENCES "units"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_audit_lines" ADD CONSTRAINT "stock_audit_lines_countedById_fkey" FOREIGN KEY ("countedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Integrity rules for stock audits ─────────────

-- At most one open (DRAFT) audit per godown, so two people cannot reconcile it twice.
CREATE UNIQUE INDEX "stock_audits_one_open_per_godown"
  ON "stock_audits" ("businessId", "godownId") WHERE "status" = 'DRAFT';

ALTER TABLE "stock_audits"
  ADD CONSTRAINT "stock_audits_approved_fields"
    CHECK (("status" = 'APPROVED') = ("approvedById" IS NOT NULL AND "approvedAt" IS NOT NULL)),
  ADD CONSTRAINT "stock_audits_cancelled_fields"
    CHECK (("status" = 'CANCELLED') = ("cancelledById" IS NOT NULL AND "cancelledAt" IS NOT NULL)),
  ADD CONSTRAINT "stock_audits_adjustment_only_when_approved"
    CHECK ("adjustmentTransactionId" IS NULL OR "status" = 'APPROVED');

ALTER TABLE "stock_audit_lines"
  ADD CONSTRAINT "stock_audit_lines_counts_non_negative"
    CHECK ("countedQuantity" >= 0 AND "countedBase" >= 0),
  ADD CONSTRAINT "stock_audit_lines_variance_consistent"
    CHECK ("varianceBase" = "countedBase" - "expectedBase"),
  ADD CONSTRAINT "stock_audit_lines_reason_not_blank"
    CHECK ("reason" IS NULL OR length(btrim("reason")) > 0);

-- An approved or cancelled audit is a permanent record: it and its lines can no longer change,
-- and audits are never deleted.
CREATE FUNCTION boltabiz_guard_stock_audit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'BOLTABIZ_IMMUTABLE: stock audits cannot be deleted; cancel instead'
      USING ERRCODE = 'P0001';
  END IF;
  IF OLD."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'BOLTABIZ_IMMUTABLE: stock audit % is %', OLD."id", OLD."status"
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER stock_audits_guard
  BEFORE UPDATE OR DELETE ON "stock_audits"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_guard_stock_audit();

CREATE FUNCTION boltabiz_guard_stock_audit_line() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  audit_status "AuditStatus";
BEGIN
  SELECT "status" INTO audit_status FROM "stock_audits"
    WHERE "id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."auditId" ELSE NEW."auditId" END);
  IF audit_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'BOLTABIZ_IMMUTABLE: counts of a % audit cannot change', audit_status
      USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER stock_audit_lines_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "stock_audit_lines"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_guard_stock_audit_line();
