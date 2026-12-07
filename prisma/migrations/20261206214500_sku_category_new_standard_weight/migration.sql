-- AlterTable: add GoldSku category (JEWELRY / BAR) and backfill from gold_items.code = 'GOLD_BAR'
ALTER TABLE "gold_skus"
  ADD COLUMN IF NOT EXISTS "category" "GoldCategoryCode" NOT NULL DEFAULT 'JEWELRY';

UPDATE "gold_skus" AS s
SET "category" = 'BAR'
FROM "gold_items" AS i
WHERE s."goldItemId" = i."id"
  AND i."code" = 'GOLD_BAR';

-- AlterTable: add ExchangeNewLine.standardWeightG
ALTER TABLE "exchange_new_lines"
  ADD COLUMN IF NOT EXISTS "standardWeightG" DECIMAL(18,4);
