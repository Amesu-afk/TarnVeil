-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mkEncPrivKey" TEXT,
ADD COLUMN     "mkVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "MasterKeyWrapper" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "sealedSecret" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MasterKeyWrapper_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MasterKeyWrapper_userId_idx" ON "MasterKeyWrapper"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MasterKeyWrapper_userId_kind_key" ON "MasterKeyWrapper"("userId", "kind");

-- AddForeignKey
ALTER TABLE "MasterKeyWrapper" ADD CONSTRAINT "MasterKeyWrapper_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
