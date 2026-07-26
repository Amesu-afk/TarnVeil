-- Persist the cover display mode so desktop and mobile render it consistently.
ALTER TABLE "Server" ADD COLUMN "bannerFit" TEXT NOT NULL DEFAULT 'contain';
