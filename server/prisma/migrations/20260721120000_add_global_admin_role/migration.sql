-- Global administrative access is bound to the immutable User.id rather than
-- to a reusable username supplied through environment configuration.
ALTER TABLE "User" ADD COLUMN "isGlobalAdmin" BOOLEAN NOT NULL DEFAULT false;
