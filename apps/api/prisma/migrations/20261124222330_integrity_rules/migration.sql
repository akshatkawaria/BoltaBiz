-- Integrity rules Prisma cannot express in schema.prisma.
-- These are a last line of defence; services validate first and return friendly errors.

-- ───────────── CHECK constraints ─────────────

ALTER TABLE "item_units"
  ADD CONSTRAINT "item_units_factor_positive" CHECK ("factor" > 0);

ALTER TABLE "transaction_lines"
  ADD CONSTRAINT "transaction_lines_quantity_positive" CHECK ("quantity" > 0 AND "quantityBase" > 0),
  ADD CONSTRAINT "transaction_lines_rate_non_negative" CHECK ("rate" IS NULL OR "rate" >= 0),
  ADD CONSTRAINT "transaction_lines_amount_non_negative" CHECK ("amount" >= 0),
  ADD CONSTRAINT "transaction_lines_transfer_godowns_differ"
    CHECK ("toGodownId" IS NULL OR "toGodownId" <> "godownId");

ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amounts_non_negative" CHECK ("totalAmount" >= 0 AND "paidAmount" >= 0),
  ADD CONSTRAINT "transactions_paid_not_above_total" CHECK ("paidAmount" <= "totalAmount"),
  ADD CONSTRAINT "transactions_payment_mode_when_paid"
    CHECK ("paidAmount" = 0 OR "paymentMode" IS NOT NULL),
  ADD CONSTRAINT "transactions_party_required"
    CHECK ("type" NOT IN ('PAYMENT_IN', 'PAYMENT_OUT', 'OPENING_BALANCE') OR "partyId" IS NOT NULL),
  -- Anything sold or bought on credit must name the party who owes / is owed.
  ADD CONSTRAINT "transactions_credit_requires_party"
    CHECK ("paidAmount" = "totalAmount" OR "partyId" IS NOT NULL OR "type" NOT IN ('SALE', 'PURCHASE')),
  ADD CONSTRAINT "transactions_override_has_reason"
    CHECK (NOT "negativeStockOverride"
           OR ("overrideById" IS NOT NULL AND length(btrim(coalesce("overrideReason", ''))) > 0)),
  ADD CONSTRAINT "transactions_void_fields"
    CHECK (("status" = 'VOID') = ("voidedAt" IS NOT NULL AND "voidedById" IS NOT NULL AND "voidReason" IS NOT NULL)),
  ADD CONSTRAINT "transactions_voucher_positive" CHECK ("voucherNo" > 0);

ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_quantity_non_zero" CHECK ("quantityBase" <> 0);

ALTER TABLE "ledger_entries"
  ADD CONSTRAINT "ledger_entries_amount_non_zero" CHECK ("amount" <> 0);

-- ───────────── Append-only history ─────────────

CREATE FUNCTION boltabiz_reject_history_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'BOLTABIZ_IMMUTABLE: % on % is not allowed; void the transaction instead',
    TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER stock_movements_append_only
  BEFORE UPDATE OR DELETE ON "stock_movements"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();

CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();

CREATE TRIGGER transaction_lines_append_only
  BEFORE UPDATE OR DELETE ON "transaction_lines"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();

CREATE TRIGGER transactions_no_delete
  BEFORE DELETE ON "transactions"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_reject_history_change();

-- A posted transaction may only change by being voided once (status/void fields).
-- Its financial content is frozen.
CREATE FUNCTION boltabiz_guard_transaction_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" = 'VOID' THEN
    RAISE EXCEPTION 'BOLTABIZ_IMMUTABLE: transaction % is already void', OLD."id"
      USING ERRCODE = 'P0001';
  END IF;
  IF NEW."businessId"     IS DISTINCT FROM OLD."businessId"
  OR NEW."voucherNo"      IS DISTINCT FROM OLD."voucherNo"
  OR NEW."type"           IS DISTINCT FROM OLD."type"
  OR NEW."occurredAt"     IS DISTINCT FROM OLD."occurredAt"
  OR NEW."partyId"        IS DISTINCT FROM OLD."partyId"
  OR NEW."totalAmount"    IS DISTINCT FROM OLD."totalAmount"
  OR NEW."paidAmount"     IS DISTINCT FROM OLD."paidAmount"
  OR NEW."paymentMode"    IS DISTINCT FROM OLD."paymentMode"
  OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
  OR NEW."createdById"    IS DISTINCT FROM OLD."createdById"
  OR NEW."negativeStockOverride" IS DISTINCT FROM OLD."negativeStockOverride"
  OR NEW."overrideReason" IS DISTINCT FROM OLD."overrideReason"
  OR NEW."overrideById"   IS DISTINCT FROM OLD."overrideById" THEN
    RAISE EXCEPTION 'BOLTABIZ_IMMUTABLE: posted transaction % cannot be edited; void it instead', OLD."id"
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER transactions_guard_update
  BEFORE UPDATE ON "transactions"
  FOR EACH ROW EXECUTE FUNCTION boltabiz_guard_transaction_update();
