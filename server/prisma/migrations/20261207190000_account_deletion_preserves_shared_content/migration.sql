-- Удаление аккаунта не должно уничтожать общий контент.
-- Групповые чаты переживают владельца (передача выполняется в транзакции,
-- см. server/src/lib/accountDeletion.ts), темы форума, посты и события остаются
-- у tombstone-пользователя «Удалённый пользователь», а ответы на удалённый пост
-- становятся постами верхнего уровня вместо каскадного удаления.

ALTER TABLE "GroupDm" DROP CONSTRAINT "GroupDm_ownerId_fkey";
ALTER TABLE "GroupDm"
  ADD CONSTRAINT "GroupDm_ownerId_fkey"
  FOREIGN KEY ("ownerId") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Discussion" DROP CONSTRAINT "Discussion_authorId_fkey";
ALTER TABLE "Discussion"
  ADD CONSTRAINT "Discussion_authorId_fkey"
  FOREIGN KEY ("authorId") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Post" DROP CONSTRAINT "Post_authorId_fkey";
ALTER TABLE "Post"
  ADD CONSTRAINT "Post_authorId_fkey"
  FOREIGN KEY ("authorId") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Post" DROP CONSTRAINT "Post_parentId_fkey";
ALTER TABLE "Post"
  ADD CONSTRAINT "Post_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "Post"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Event" DROP CONSTRAINT "Event_organizerId_fkey";
ALTER TABLE "Event"
  ADD CONSTRAINT "Event_organizerId_fkey"
  FOREIGN KEY ("organizerId") REFERENCES "User"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
