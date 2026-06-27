-- Replies keep a reference to the original DM without copying its plaintext.
ALTER TABLE "DirectMessage" ADD COLUMN "replyToId" TEXT
REFERENCES "DirectMessage"("id") ON DELETE SET NULL;

CREATE INDEX "DirectMessage_replyToId_idx"
ON "DirectMessage"("replyToId");
