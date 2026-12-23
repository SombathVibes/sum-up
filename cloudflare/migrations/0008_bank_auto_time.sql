-- When the bank report is posted in the group, 'HH:MM' Phnom Penh (tgcloud/lib/bankauto.js).
ALTER TABLE "groups" ADD COLUMN "bank_auto_time" TEXT NOT NULL DEFAULT '21:00';
