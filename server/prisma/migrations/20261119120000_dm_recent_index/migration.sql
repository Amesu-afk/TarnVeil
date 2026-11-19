-- Ограниченное окно сайдбара лички читает последние сообщения по каждой стороне.
-- Без (senderId, createdAt) ветка «я отправил» использовала префикс
-- (senderId, recipientId, createdAt) и сортировала результат целиком.
CREATE INDEX "DirectMessage_senderId_createdAt_idx" ON "DirectMessage"("senderId", "createdAt");
