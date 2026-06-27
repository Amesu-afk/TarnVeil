-- Soft deletion preserves reply chains while removing message contents.
ALTER TABLE "DirectMessage" ADD COLUMN "editedAt" DATETIME;
ALTER TABLE "DirectMessage" ADD COLUMN "deletedAt" DATETIME;
