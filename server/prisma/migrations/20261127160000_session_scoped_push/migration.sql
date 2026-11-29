-- Push delivery must end when the owning browser/device session is revoked.
-- Existing tokens cannot be mapped to a Session safely, so drop them and let
-- clients register again after their next authenticated launch.
ALTER TABLE "PushToken" ADD COLUMN "sessionId" TEXT;

DELETE FROM "PushToken";

ALTER TABLE "PushToken" ALTER COLUMN "sessionId" SET NOT NULL;
ALTER TABLE "PushToken"
  ADD CONSTRAINT "PushToken_sessionId_fkey"
  FOREIGN KEY ("sessionId") REFERENCES "Session"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "PushToken_sessionId_idx" ON "PushToken"("sessionId");
