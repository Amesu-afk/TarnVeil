-- Поток переписки: обычный облачный чат и отдельный секретный (E2EE).
ALTER TABLE "DirectMessage" ADD COLUMN "thread" TEXT NOT NULL DEFAULT 'main';

-- История и списки диалогов ходят по паре собеседников внутри потока.
CREATE INDEX "DirectMessage_senderId_recipientId_thread_createdAt_idx"
  ON "DirectMessage"("senderId", "recipientId", "thread", "createdAt");
