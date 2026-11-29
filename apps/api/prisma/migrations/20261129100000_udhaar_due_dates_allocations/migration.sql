-- Udhaar: due dates and payment terms, payment allocations, due-date audit trail.
-- Additive only: existing rows keep their values; historical bills get no invented due date.


-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "defaultPaymentTermDays" INTEGER,
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata';

-- AlterTable
ALTER TABLE "parties" ADD COLUMN     "paymentTermDays" INTEGER;

-- AlterTable
ALTER TABLE "transactions" ADD COLUMN     "dueDate" DATE,
ADD COLUMN     "paymentTermDays" INTEGER;

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "due_date_changes" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "oldDueDate" DATE,
    "newDueDate" DATE,
    "reason" TEXT,
    "changedById" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "due_date_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_allocations_businessId_billId_idx" ON "payment_allocations"("businessId", "billId");

-- CreateIndex
CREATE INDEX "payment_allocations_businessId_paymentId_idx" ON "payment_allocations"("businessId", "paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_paymentId_billId_key" ON "payment_allocations"("paymentId", "billId");

-- CreateIndex
CREATE INDEX "due_date_changes_businessId_transactionId_idx" ON "due_date_changes"("businessId", "transactionId");

-- CreateIndex
CREATE INDEX "transactions_businessId_dueDate_idx" ON "transactions"("businessId", "dueDate");

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_businessId_paymentId_fkey" FOREIGN KEY ("businessId", "paymentId") REFERENCES "transactions"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_businessId_billId_fkey" FOREIGN KEY ("businessId", "billId") REFERENCES "transactions"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "due_date_changes" ADD CONSTRAINT "due_date_changes_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "due_date_changes" ADD CONSTRAINT "due_date_changes_businessId_transactionId_fkey" FOREIGN KEY ("businessId", "transactionId") REFERENCES "transactions"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "due_date_changes" ADD CONSTRAINT "due_date_changes_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Integrity rules ─────────────

ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_default_term_range"
    CHECK ("defaultPaymentTermDays" IS NULL OR "defaultPaymentTermDays" BETWEEN 0 AND 365);
ALTER TABLE "parties"
  ADD CONSTRAINT "parties_term_range"
    CHECK ("paymentTermDays" IS NULL OR "paymentTermDays" BETWEEN 0 AND 365);
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_term_range"
    CHECK ("paymentTermDays" IS NULL OR "paymentTermDays" BETWEEN 0 AND 365);
ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "payment_allocations_not_self" CHECK ("paymentId" <> "billId");

-- Allocations and the due-date audit trail are history: never edited or deleted.
CREATE TRIGGER payment_allocations_append_only
  BEFORE UPDATE OR DELETE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();

CREATE TRIGGER due_date_changes_append_only
  BEFORE UPDATE OR DELETE ON "due_date_changes"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();
