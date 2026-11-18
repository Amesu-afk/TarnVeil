-- Поиск по содержимому использует LIKE '%...%' (Prisma contains), поэтому
-- обычные btree-индексы не помогают. pg_trgm — доверенное расширение PostgreSQL
-- 13+, его может создать владелец базы без superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "Post_content_trgm_idx" ON "Post" USING gin ("content" gin_trgm_ops);
CREATE INDEX "Discussion_title_trgm_idx" ON "Discussion" USING gin ("title" gin_trgm_ops);
CREATE INDEX "User_usernameLower_trgm_idx" ON "User" USING gin ("usernameLower" gin_trgm_ops);
CREATE INDEX "User_displayName_trgm_idx" ON "User" USING gin ("displayName" gin_trgm_ops);
CREATE INDEX "Server_name_trgm_idx" ON "Server" USING gin ("name" gin_trgm_ops);
CREATE INDEX "Server_description_trgm_idx" ON "Server" USING gin ("description" gin_trgm_ops);
