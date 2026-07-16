-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "displayName" TEXT,
    "avatarUrl" TEXT,
    "passwordHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME,
    "statusText" TEXT,
    "bannedAt" DATETIME,
    "bannedUntil" DATETIME,
    "bannedReason" TEXT,
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "isGuest" BOOLEAN NOT NULL DEFAULT false,
    "pubKey" TEXT,
    "encPrivKey" TEXT,
    "notifyDm" BOOLEAN NOT NULL DEFAULT true,
    "notifyMention" BOOLEAN NOT NULL DEFAULT true,
    "notifyCall" BOOLEAN NOT NULL DEFAULT true,
    "dndEnabled" BOOLEAN NOT NULL DEFAULT false,
    "announcementsSeenAt" DATETIME
);
INSERT INTO "new_User" ("announcementsSeenAt", "avatarUrl", "bannedAt", "bannedReason", "bannedUntil", "createdAt", "displayName", "dndEnabled", "encPrivKey", "id", "lastSeenAt", "notifyCall", "notifyDm", "notifyMention", "passwordHash", "pubKey", "sessionVersion", "statusText", "username") SELECT "announcementsSeenAt", "avatarUrl", "bannedAt", "bannedReason", "bannedUntil", "createdAt", "displayName", "dndEnabled", "encPrivKey", "id", "lastSeenAt", "notifyCall", "notifyDm", "notifyMention", "passwordHash", "pubKey", "sessionVersion", "statusText", "username" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE INDEX "User_avatarUrl_idx" ON "User"("avatarUrl");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
