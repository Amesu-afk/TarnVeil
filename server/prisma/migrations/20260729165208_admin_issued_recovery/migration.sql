-- AlterTable
ALTER TABLE "User" ADD COLUMN     "adminRecoveryEncPrivKey" TEXT,
ADD COLUMN     "adminRecoveryIssuedAt" TIMESTAMP(3);
