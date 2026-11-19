-- hasEncryptedHistory ищет хотя бы одно личное сообщение с префиксом e2e:.
-- Обычный OR по senderId/recipientId вместе с LIKE уходил в seq scan по всей
-- таблице. Частичный индекс делает обе ветки индексным поиском первой строки.
CREATE INDEX "DirectMessage_senderId_e2e_idx"
  ON "DirectMessage"("senderId")
  WHERE "content" LIKE 'e2e:%';

CREATE INDEX "DirectMessage_recipientId_e2e_idx"
  ON "DirectMessage"("recipientId")
  WHERE "content" LIKE 'e2e:%';
