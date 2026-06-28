-- CreateTable
CREATE TABLE "GroupDm" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GroupDm_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GroupDmMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastReadAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GroupDmMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "GroupDm" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GroupDmMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "clientId" TEXT,
    "groupId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attachmentUrl" TEXT,
    "attachmentName" TEXT,
    "attachmentType" TEXT,
    "attachmentSize" INTEGER,
    CONSTRAINT "GroupDmMessage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "GroupDm" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupDmMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "GroupDm_ownerId_idx" ON "GroupDm"("ownerId");
CREATE INDEX "GroupDm_updatedAt_idx" ON "GroupDm"("updatedAt");
CREATE UNIQUE INDEX "GroupDmMember_groupId_userId_key" ON "GroupDmMember"("groupId", "userId");
CREATE INDEX "GroupDmMember_userId_idx" ON "GroupDmMember"("userId");
CREATE UNIQUE INDEX "GroupDmMessage_senderId_clientId_key" ON "GroupDmMessage"("senderId", "clientId");
CREATE INDEX "GroupDmMessage_groupId_createdAt_idx" ON "GroupDmMessage"("groupId", "createdAt");
