-- The bank report posted in the group at 21:00 every day (tgcloud/lib/bankauto.js):
-- who switched it on (0: off) and the last day sent, 'YYYY-MM-DD'.
ALTER TABLE "groups" ADD COLUMN "bank_auto_by" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "groups" ADD COLUMN "bank_auto_day" TEXT NOT NULL DEFAULT '';
