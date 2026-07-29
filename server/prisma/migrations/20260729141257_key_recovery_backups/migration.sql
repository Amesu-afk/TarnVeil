-- AlterTable
ALTER TABLE "User" ADD COLUMN     "escrowEncPrivKey" TEXT,
ADD COLUMN     "escrowOptOutAt" TIMESTAMP(3),
ADD COLUMN     "recoveryCreatedAt" TIMESTAMP(3),
ADD COLUMN     "recoveryEncPrivKey" TEXT;
