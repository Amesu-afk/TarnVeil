-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "remindedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "notifyEvent" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "Event_remindedAt_startAt_idx" ON "Event"("remindedAt", "startAt");
