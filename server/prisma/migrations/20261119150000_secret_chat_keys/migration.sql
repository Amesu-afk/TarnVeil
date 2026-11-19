-- Секретные чаты: отдельная пара ключей, не связанная с Master Key и escrow.
ALTER TABLE "User"
  ADD COLUMN "secretPubKey" TEXT,
  ADD COLUMN "secretEncPrivKey" TEXT,
  ADD COLUMN "secretKeyVersion" INTEGER NOT NULL DEFAULT 0;

-- Шифрованная копия Secret Master Key. Открывается только кодом восстановления,
-- которого нет на сервере; escrow-обёрток у секретных ключей нет.
CREATE TABLE "SecretKeyBackup" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "salt" TEXT NOT NULL,
  "iv" TEXT NOT NULL,
  "ciphertext" TEXT NOT NULL,
  "verifier" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "SecretKeyBackup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SecretKeyBackup_userId_key" ON "SecretKeyBackup"("userId");

ALTER TABLE "SecretKeyBackup"
  ADD CONSTRAINT "SecretKeyBackup_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
