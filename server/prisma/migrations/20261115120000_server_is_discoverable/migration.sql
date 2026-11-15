-- Открытые сообщества: видно в глобальном поиске и вступление в один клик.
-- По умолчанию включено (сообщество открытое), владелец/админ может закрыть.
-- AlterTable
ALTER TABLE "Server" ADD COLUMN     "isDiscoverable" BOOLEAN NOT NULL DEFAULT true;
