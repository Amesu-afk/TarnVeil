-- Privacy-safe correction for 20261115120000_server_is_discoverable.
-- That migration used DEFAULT true, so every pre-existing invite-only community
-- became discoverable. We cannot distinguish that automatic backfill from a
-- later deliberate opt-in, so fail closed: existing non-official communities must
-- be opened explicitly again by their owner/admin. Official communities stay
-- discoverable. New communities are private by default.
ALTER TABLE "Server" ALTER COLUMN "isDiscoverable" SET DEFAULT false;

UPDATE "Server"
   SET "isDiscoverable" = false
 WHERE "isDiscoverable" = true
   AND "isOfficial" = false;
