CREATE INDEX IF NOT EXISTS "User_avatarUrl_idx" ON "User"("avatarUrl");
CREATE INDEX IF NOT EXISTS "Server_avatarUrl_idx" ON "Server"("avatarUrl");
CREATE INDEX IF NOT EXISTS "Server_bannerUrl_idx" ON "Server"("bannerUrl");
CREATE INDEX IF NOT EXISTS "Message_attachmentUrl_idx" ON "Message"("attachmentUrl");
CREATE INDEX IF NOT EXISTS "DirectMessage_attachmentUrl_idx" ON "DirectMessage"("attachmentUrl");
CREATE INDEX IF NOT EXISTS "GroupDm_avatarUrl_idx" ON "GroupDm"("avatarUrl");
CREATE INDEX IF NOT EXISTS "GroupDmMessage_attachmentUrl_idx" ON "GroupDmMessage"("attachmentUrl");
CREATE INDEX IF NOT EXISTS "Post_attachmentUrl_idx" ON "Post"("attachmentUrl");
