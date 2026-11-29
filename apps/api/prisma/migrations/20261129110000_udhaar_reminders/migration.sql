-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('UPCOMING', 'DUE_TODAY', 'OVERDUE', 'LONG_OVERDUE', 'PROMISE_MISSED');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('OPEN', 'SNOOZED', 'DONE', 'SUPERSEDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "UdhaarSide" AS ENUM ('RECEIVABLE', 'PAYABLE');

-- CreateEnum
CREATE TYPE "FollowUpAction" AS ENUM ('CONTACTED', 'PROMISED', 'PAYMENT_RECEIVED', 'NO_RESPONSE', 'FOLLOW_UP_LATER', 'SNOOZED', 'WHATSAPP_PREPARED', 'WHATSAPP_OPENED');

-- CreateEnum
CREATE TYPE "ContactChannel" AS ENUM ('CALL', 'VISIT', 'WHATSAPP', 'SMS', 'OTHER');

-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "longOverdueDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "reminderDaysAfter" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "reminderDaysBefore" INTEGER NOT NULL DEFAULT 3,
ADD COLUMN     "reminderRepeatDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "remindersEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "supplierDaysBefore" INTEGER NOT NULL DEFAULT 3;

-- CreateTable
CREATE TABLE "reminders" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "billId" TEXT,
    "followUpId" TEXT,
    "side" "UdhaarSide" NOT NULL,
    "kind" "ReminderKind" NOT NULL,
    "scheduledOn" DATE NOT NULL,
    "billDueDate" DATE,
    "outstanding" DECIMAL(14,2) NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'OPEN',
    "snoozedUntil" DATE,
    "resolution" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "follow_ups" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "side" "UdhaarSide" NOT NULL,
    "billId" TEXT,
    "reminderId" TEXT,
    "action" "FollowUpAction" NOT NULL,
    "channel" "ContactChannel",
    "promisedDate" DATE,
    "promisedAmount" DECIMAL(14,2),
    "followUpOn" DATE,
    "note" TEXT,
    "outstanding" DECIMAL(14,2) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminder_runs" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "runDate" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created" INTEGER NOT NULL DEFAULT 0,
    "closed" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "reminder_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reminders_businessId_status_scheduledOn_idx" ON "reminders"("businessId", "status", "scheduledOn");

-- CreateIndex
CREATE INDEX "reminders_businessId_partyId_idx" ON "reminders"("businessId", "partyId");

-- CreateIndex
CREATE INDEX "reminders_businessId_billId_idx" ON "reminders"("businessId", "billId");

-- CreateIndex
CREATE UNIQUE INDEX "reminders_businessId_dedupeKey_key" ON "reminders"("businessId", "dedupeKey");

-- CreateIndex
CREATE INDEX "follow_ups_businessId_partyId_createdAt_idx" ON "follow_ups"("businessId", "partyId", "createdAt");

-- CreateIndex
CREATE INDEX "follow_ups_businessId_action_promisedDate_idx" ON "follow_ups"("businessId", "action", "promisedDate");

-- CreateIndex
CREATE UNIQUE INDEX "reminder_runs_businessId_runDate_key" ON "reminder_runs"("businessId", "runDate");

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_businessId_partyId_fkey" FOREIGN KEY ("businessId", "partyId") REFERENCES "parties"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_businessId_billId_fkey" FOREIGN KEY ("businessId", "billId") REFERENCES "transactions"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_followUpId_fkey" FOREIGN KEY ("followUpId") REFERENCES "follow_ups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_businessId_partyId_fkey" FOREIGN KEY ("businessId", "partyId") REFERENCES "parties"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_businessId_billId_fkey" FOREIGN KEY ("businessId", "billId") REFERENCES "transactions"("businessId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "reminders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminder_runs" ADD CONSTRAINT "reminder_runs_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Integrity rules ─────────────

ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_reminder_days_range" CHECK (
    "reminderDaysBefore" BETWEEN 0 AND 60 AND "reminderDaysAfter" BETWEEN 0 AND 60
    AND "reminderRepeatDays" BETWEEN 1 AND 90 AND "longOverdueDays" BETWEEN 1 AND 365
    AND "supplierDaysBefore" BETWEEN 0 AND 60);
ALTER TABLE "reminders"
  ADD CONSTRAINT "reminders_snooze_has_date" CHECK ("status" <> 'SNOOZED' OR "snoozedUntil" IS NOT NULL),
  ADD CONSTRAINT "reminders_target" CHECK ("billId" IS NOT NULL OR "followUpId" IS NOT NULL);
ALTER TABLE "follow_ups"
  ADD CONSTRAINT "follow_ups_promise_has_date" CHECK ("action" <> 'PROMISED' OR "promisedDate" IS NOT NULL),
  ADD CONSTRAINT "follow_ups_promised_amount_positive" CHECK ("promisedAmount" IS NULL OR "promisedAmount" > 0);

-- Follow-ups are history: never edited or deleted. (Reminders change status, so they are not.)
CREATE TRIGGER follow_ups_append_only
  BEFORE UPDATE OR DELETE ON "follow_ups"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();
