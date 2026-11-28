-- Packaging configurations: a product may have several sizes of the same package
-- ("Chawal bori 30 kg" and "Chawal bori 50 kg"), one of them the default.
-- Existing rows keep their factor and become the active default of their unit. Nothing else
-- in existing data changes.

ALTER TABLE "item_units" ADD COLUMN "id" TEXT;
UPDATE "item_units" SET "id" = 'iu_' || md5("itemId" || ':' || "unitId");
ALTER TABLE "item_units" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "item_units" ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "item_units" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "item_units" DROP CONSTRAINT "item_units_pkey";
ALTER TABLE "item_units" ADD CONSTRAINT "item_units_pkey" PRIMARY KEY ("id");

-- The same size twice for one product and unit means nothing.
CREATE UNIQUE INDEX "item_units_itemId_unitId_factor_key" ON "item_units"("itemId", "unitId", "factor");
CREATE INDEX "item_units_itemId_unitId_idx" ON "item_units"("itemId", "unitId");

-- At most one active default size per product and unit.
CREATE UNIQUE INDEX "item_units_one_default" ON "item_units"("itemId", "unitId")
  WHERE "isDefault" AND "isActive";

-- The package size a line was entered with (base units per package), so a one-off
-- "is baar 40 kilo ki bori" stays visible later. Null on earlier lines: quantityBase / quantity.
ALTER TABLE "transaction_lines" ADD COLUMN "unitFactor" DECIMAL(14,6);
ALTER TABLE "transaction_lines"
  ADD CONSTRAINT "transaction_lines_unitFactor_positive" CHECK ("unitFactor" IS NULL OR "unitFactor" > 0);
