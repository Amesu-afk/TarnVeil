-- Нормализованный логин: занятость имени всегда считалась без учёта регистра, но
-- проверка жила только в коде и не спасала от гонки двух одновременных регистраций.

-- 1. Колонка заводится пустой: на живой базе значения ещё неоткуда взять.
ALTER TABLE "User" ADD COLUMN "usernameLower" TEXT;

-- 2. Заполняем по существующим именам.
UPDATE "User" SET "usernameLower" = lower("username");

-- 3. Предохранитель. Если в базе уже лежат имена, различающиеся ТОЛЬКО регистром
--    (их могла пропустить прежняя проверка в гонке), уникальный индекс не создастся.
--    Падаем здесь с внятным текстом и списком имён, а не с кодом ошибки Postgres на
--    шаге 5 — иначе на выкате пришлось бы гадать, что именно помешало.
DO $$
DECLARE dups TEXT;
BEGIN
  SELECT string_agg(u, ', ') INTO dups FROM (
    SELECT "usernameLower" AS u FROM "User" GROUP BY "usernameLower" HAVING count(*) > 1
  ) d;
  IF dups IS NOT NULL THEN
    RAISE EXCEPTION 'Логины, различающиеся только регистром, уже существуют: %. Переименуйте лишние аккаунты и повторите миграцию.', dups;
  END IF;
END $$;

-- 4. Теперь колонка заполнена у всех и обязательна.
ALTER TABLE "User" ALTER COLUMN "usernameLower" SET NOT NULL;

-- 5. Собственно защита от гонки.
CREATE UNIQUE INDEX "User_usernameLower_key" ON "User"("usernameLower");
