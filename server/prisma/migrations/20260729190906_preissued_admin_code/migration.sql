-- AlterTable
ALTER TABLE "RetiredKey" ADD COLUMN     "adminRecoveryCodeSealed" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "adminRecoveryCodeSealed" TEXT;
