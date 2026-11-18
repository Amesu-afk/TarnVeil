-- Удаление аккаунта и админ-удаление делают deleteMany по authorId; без индекса
-- это seq scan по всей таблице сообщений каналов.
CREATE INDEX "Message_authorId_idx" ON "Message"("authorId");
