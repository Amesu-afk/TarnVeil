-- Client-generated ids make Socket.IO retries idempotent per sender.
ALTER TABLE "DirectMessage" ADD COLUMN "clientId" TEXT;

CREATE UNIQUE INDEX "DirectMessage_senderId_clientId_key"
ON "DirectMessage"("senderId", "clientId");
