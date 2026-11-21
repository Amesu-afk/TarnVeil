-- CreateTable
CREATE TABLE "QrLoginTicket" (
    "id" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "shortCode" TEXT NOT NULL,
    "ephPub" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "userId" TEXT,
    "envelope" TEXT,
    "requestingIp" TEXT,
    "requestingUa" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),

    CONSTRAINT "QrLoginTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "QrLoginTicket_shortCode_key" ON "QrLoginTicket"("shortCode");

-- CreateIndex
CREATE INDEX "QrLoginTicket_expiresAt_idx" ON "QrLoginTicket"("expiresAt");
