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
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "attachmentUrl" TEXT,
    "attachmentName" TEXT,
    "attachmentType" TEXT,
    "attachmentSize" INTEGER,
    CONSTRAINT "GroupDmMessage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "GroupDm" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMessage_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "GroupDmMessage" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_GroupDmMessage" ("attachmentName", "attachmentSize", "attachmentType", "attachmentUrl", "clientId", "content", "createdAt", "deletedAt", "editedAt", "groupId", "id", "replyToId", "senderId") SELECT "attachmentName", "attachmentSize", "attachmentType", "attachmentUrl", "clientId", "content", "createdAt", "deletedAt", "editedAt", "groupId", "id", "replyToId", "senderId" FROM "GroupDmMessage";
DROP TABLE "GroupDmMessage";
ALTER TABLE "new_GroupDmMessage" RENAME TO "GroupDmMessage";
CREATE INDEX "GroupDmMessage_groupId_createdAt_idx" ON "GroupDmMessage"("groupId", "createdAt");
CREATE INDEX "GroupDmMessage_replyToId_idx" ON "GroupDmMessage"("replyToId");
CREATE INDEX "GroupDmMessage_attachmentUrl_idx" ON "GroupDmMessage"("attachmentUrl");
CREATE UNIQUE INDEX "GroupDmMessage_senderId_clientId_key" ON "GroupDmMessage"("senderId", "clientId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
