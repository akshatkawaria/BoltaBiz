-- AlterTable
ALTER TABLE "parties" ADD COLUMN     "whatsappOptInAt" TIMESTAMP(3),
ADD COLUMN     "whatsappOptOut" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "whatsappOptOutAt" TIMESTAMP(3),
ADD COLUMN     "whatsappOptOutReason" TEXT;
