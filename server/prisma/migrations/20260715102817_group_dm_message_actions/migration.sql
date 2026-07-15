-- CreateTable
CREATE TABLE "GroupDmMessageReaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GroupDmMessageReaction_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "GroupDmMessage" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMessageReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_GroupDmMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT,
    "groupId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replyToId" TEXT,
    "editedAt" DATETIME,
    "deletedAt" DATETIME,
    "attachmentUrl" TEXT,
    "attachmentName" TEXT,
    "attachmentType" TEXT,
    "attachmentSize" INTEGER,
    CONSTRAINT "GroupDmMessage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "GroupDm" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMessage_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "GroupDmMessage" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_GroupDmMessage" ("attachmentName", "attachmentSize", "attachmentType", "attachmentUrl", "clientId", "content", "createdAt", "groupId", "id", "senderId") SELECT "attachmentName", "attachmentSize", "attachmentType", "attachmentUrl", "clientId", "content", "createdAt", "groupId", "id", "senderId" FROM "GroupDmMessage";
DROP TABLE "GroupDmMessage";
ALTER TABLE "new_GroupDmMessage" RENAME TO "GroupDmMessage";
CREATE INDEX "GroupDmMessage_groupId_createdAt_idx" ON "GroupDmMessage"("groupId", "createdAt");
CREATE INDEX "GroupDmMessage_replyToId_idx" ON "GroupDmMessage"("replyToId");
CREATE INDEX "GroupDmMessage_attachmentUrl_idx" ON "GroupDmMessage"("attachmentUrl");
CREATE UNIQUE INDEX "GroupDmMessage_senderId_clientId_key" ON "GroupDmMessage"("senderId", "clientId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "GroupDmMessageReaction_userId_idx" ON "GroupDmMessageReaction"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "GroupDmMessageReaction_messageId_userId_emoji_key" ON "GroupDmMessageReaction"("messageId", "userId", "emoji");
