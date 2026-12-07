-- PostgreSQL не создаёт индексы на FK-колонки автоматически: без них каскадные
-- удаления и join'ы по этим полям идут seq scan'ом и деградируют с ростом таблиц.
-- Составные unique-индексы здесь не помогают, если нужное поле не первое.

CREATE INDEX "Server_ownerId_idx" ON "Server"("ownerId");
CREATE INDEX "Membership_serverId_idx" ON "Membership"("serverId");
CREATE INDEX "Invite_serverId_idx" ON "Invite"("serverId");
CREATE INDEX "Discussion_authorId_idx" ON "Discussion"("authorId");
CREATE INDEX "Post_authorId_idx" ON "Post"("authorId");
CREATE INDEX "Event_organizerId_idx" ON "Event"("organizerId");
CREATE INDEX "EventRsvp_userId_idx" ON "EventRsvp"("userId");
CREATE INDEX "Reaction_userId_idx" ON "Reaction"("userId");
CREATE INDEX "Report_reporterId_idx" ON "Report"("reporterId");
CREATE INDEX "FriendNickname_targetId_idx" ON "FriendNickname"("targetId");
