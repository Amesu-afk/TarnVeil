-- Свободные строки для состояний молча пропускали опечатки и старые значения
-- (например, 'Admin' или 'Secret'): проверка прав или шифрования обходилась.
-- Ограничения добавляем NOT VALID: новые INSERT/UPDATE проверяются сразу, а
-- существующие строки не блокируют деплой. После инспекции данных выполнить
-- VALIDATE CONSTRAINT для каждого:
--   ALTER TABLE "Membership" VALIDATE CONSTRAINT "Membership_role_check";
--   ALTER TABLE "DirectMessage" VALIDATE CONSTRAINT "DirectMessage_kind_check";
--   ALTER TABLE "DirectMessage" VALIDATE CONSTRAINT "DirectMessage_thread_check";
--   ALTER TABLE "QrLoginTicket" VALIDATE CONSTRAINT "QrLoginTicket_status_check";
--   ALTER TABLE "Punishment" VALIDATE CONSTRAINT "Punishment_type_check";

-- Владелец выводится из Server.ownerId, в Membership.role его быть не должно.
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_role_check"
  CHECK ("role" IN ('member', 'moderator', 'admin')) NOT VALID;

-- text | missed_call (системная запись о пропущенном звонке).
ALTER TABLE "DirectMessage" ADD CONSTRAINT "DirectMessage_kind_check"
  CHECK ("kind" IN ('text', 'missed_call')) NOT VALID;

-- main | secret: неизвестное значение не должно молча трактоваться как обычный чат.
ALTER TABLE "DirectMessage" ADD CONSTRAINT "DirectMessage_thread_check"
  CHECK ("thread" IN ('main', 'secret')) NOT VALID;

ALTER TABLE "QrLoginTicket" ADD CONSTRAINT "QrLoginTicket_status_check"
  CHECK ("status" IN ('pending', 'approved', 'claimed')) NOT VALID;

ALTER TABLE "Punishment" ADD CONSTRAINT "Punishment_type_check"
  CHECK ("type" IN ('mute', 'ban', 'kick')) NOT VALID;
