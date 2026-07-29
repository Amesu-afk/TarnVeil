-- CreateTable
CREATE TABLE "RetiredKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pubKey" TEXT NOT NULL,
    "encPrivKey" TEXT NOT NULL,
    "escrowEncPrivKey" TEXT,
    "recoveryEncPrivKey" TEXT,
    "adminRecoveryEncPrivKey" TEXT,
    "retiredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetiredKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RetiredKey_userId_retiredAt_idx" ON "RetiredKey"("userId", "retiredAt");

-- AddForeignKey
ALTER TABLE "RetiredKey" ADD CONSTRAINT "RetiredKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
