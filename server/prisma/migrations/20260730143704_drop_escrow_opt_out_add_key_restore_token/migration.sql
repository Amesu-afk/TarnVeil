/*
  Warnings:

  - You are about to drop the column `escrowOptOutAt` on the `User` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "User" DROP COLUMN "escrowOptOutAt",
ADD COLUMN     "keyRestoreToken" TEXT;
