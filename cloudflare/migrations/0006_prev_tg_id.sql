-- A group upgraded to a supergroup gets a new chat id; the old one is kept so
-- a sync also reads the history from before the upgrade (lib/store.js migrateGroup).
ALTER TABLE "groups" ADD COLUMN "prev_tg_id" INTEGER NOT NULL DEFAULT 0;
