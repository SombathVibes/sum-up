-- The members and agents a group's lottery report follows, as JSON (tgcloud/lib/daily.js).
-- '[]' on rows saved before: the one member in member_code.
ALTER TABLE "group_lottery_settings" ADD COLUMN "people" TEXT NOT NULL DEFAULT '[]';
