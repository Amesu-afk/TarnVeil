# Манифест TarnVeil — черновик

Статус: реализован 21 ноября 2026. Страницы `/manifest.html` и
`/en/manifest.html` собраны и встроены (about, футеры всех продуктовых
страниц, политика, sitemap, цели Метрики). Раздел «Чек-лист» ниже — что
проверено кодом, а что осталось сделать руками перед публикацией.

Контекст позиционирования: конец 2025 закрылся Guilded, Revolt сменил имя на
Stoat и не выдержал наплыва; Discord перед IPO вводит рекламу (Ads Manager,
Orbs) и обязательную проверку возраста по видео-селфи или документам
(отложена на вторую половину 2026 после бэклаша, утечка ~70 000 документов
через партнёра проверки). Поиски альтернатив росли на порядок за дни.
Окно: до момента, когда конкуренты достроят онбординг для беженцев.

Тон: как у rest-документации проекта — проверяемо, без превосходных степеней,
без обещаний невыполненного. Каждое утверждение манифеста либо факт о
действующем коде, либо обязательство, которое мы можем сдержать.

---

## Текст манифеста (RU)

> **Источником правды теперь является страница** `client/public/manifest.html`
> (+ `/en/manifest.html`). 21.11.2026 текст там переписан «человеческим» тоном:
> короткие фразы, обращение к читателю, никаких «законодательство заставит».
> Факты при этом не менялись. Дополнительно блок про ботов обновлён по факту:
> вебхуки для сообществ уже существуют. Проект делает один человек, поэтому
> текст в первой личности («я»), без «мы» и «команды». Ниже — исходная рабочая
> версия для истории.

### Заголовок и подзаголовок

> # Манифест TarnVeil
>
> Мессенджер, который не попросит ваш паспорт.
>
> Мы наблюдаем, как платформы, выросшие на доверии сообществ, вводят рекламу,
> «валюту за просмотр» и проверку возраста по селфи с документа. TarnVeil
> устроен иначе — и мы фиксируем это письменно, чтобы вы могли проверять нас,
> а не верить на слово.

### Что мы обещаем

1. **Никаких документов и селфи.** Для регистрации нужен логин и пароль.
   Мы не просим почту, телефон, скан паспорта и не сканируем лицо. Если
   законодательство когда-нибудь заставит менять это правило, мы объявим об
   изменении до его вступления в силу — не постфактум.
2. **Никакой рекламы.** Ни баннеров, ни «квестов», ни наград за просмотр
   рекламных роликов. Платформа не продаёт ваш взгляд рекламодателю.
3. **Секретные чаты остаются вашими.** В секретных личных чатах сообщения
   и вложения шифруются на устройствах участников. Ключи этих чатов не
   передаются оператору, и открыть такую переписку по запросу или через
   админку нельзя.
4. **Ключевые технологии открыты для проверки.** Модель шумоподавления
   опубликована отдельным пакетом с кодом и весами (Apache-2.0), код
   голосового сервера публикуется зеркалом. Не верьте — проверьте.
5. **Базовое общение бесплатно.** Личные и групповые чаты, сообщества,
   голосовые комнаты и звонки не прячутся за подпиской.
6. **Мы не выдаём изменения политики за «улучшения».** Изменения приватности
   и шифрования публикуются с датой вступления в силу и объяснением в
   приложении.

### Чего мы НЕ обещаем (честно)

- Обычные (несекретные) личные чаты шифруются при хранении, но их содержимое
  технически доступно оператору — это описано в политике без прикрас. Если
  нужна переписка, которую не может прочитать никто, кроме собеседника, —
  используйте секретный чат.
- Сквозное шифрование не скрывает служебные данные: кто, кому и когда писал.
- Голосовой сервер рассчитан на небольшие комнаты (до 25 участников) и
  помечен как экспериментальный. Мы это не скрываем, а указываем.
- Ботов и публичного API пока нет. В планах — но мы не станем обещать сроки,
  в которых не уверены.

### Финал

> TarnVeil — не корпорация, готовящаяся к IPO, а маленькая команда, которая
> сама ходит по своим голосовым комнатам. Если мы нарушим что-то из этого
> списка — вы имеете полное право уйти, забрав сообщество. Мы сделаем
> переезд честным: экспорт данных не будет платной функцией.

---

## Текст манифеста (EN)

> Same as above: the live page `client/public/en/manifest.html` is the source
> of truth and has been rewritten in a plainer, human voice. The text below is
> the original working draft, kept for history.

> # The TarnVeil Manifesto
>
> A messenger that will never ask for your passport.
>
> We have watched platforms built on community trust roll out ads, ads-based
> reward currency and mandatory age checks via selfie or government ID.
> TarnVeil is built differently — and we are putting that in writing, so you
> can verify us instead of taking our word for it.

1. **No documents, no selfies.** An account is a username and a password.
   We do not ask for your email, phone number, passport scan or face. If the
   law ever forces this rule to change, we will announce it before it takes
   effect — not after.
2. **No advertising.** No banners, no "quests", no rewards for watching
   sponsored videos. The platform does not sell your attention.
3. **Secret chats stay yours.** In secret direct chats, messages and
   attachments are encrypted on participants' devices. The keys are never
   given to the operator, so this history cannot be opened by request or
   from an admin panel.
4. **Core technology is open to inspection.** The denoising model is
   published as a separate package with code and weights (Apache-2.0); the
   voice server code is published as a mirror. Don't trust — verify.
5. **Basic communication is free.** Direct and group chats, communities,
   voice rooms and calls are not locked behind a subscription.
6. **No policy changes disguised as "improvements".** Privacy and encryption
   changes ship with an effective date and an in-app explanation.

### What we do NOT promise

- Ordinary (non-secret) direct chats are encrypted at rest, but their
  contents are technically accessible to the operator — the policy says so
  plainly. For conversations nobody else can read, use secret chats.
- End-to-end encryption does not hide service data: who wrote to whom, and
  when.
- The voice server targets small rooms (up to 25 participants) and is marked
  experimental. We say so instead of hiding it.
- Bots and a public API are not here yet. They are planned — but we will not
  promise deadlines we are not sure about.

> TarnVeil is not a corporation preparing for an IPO. It is a small team
> that hangs out in its own voice rooms. If we break anything on this list,
> you have every right to leave and take your community with you — and we
> will keep migration honest: data export will never be a paid feature.

---

## Структура страницы `/manifest.html` (+ `/en/manifest.html`)

Семейство product-страниц (`/product-pages.css`), тёмная тема, акцент
`#a998ff`, как в about.html.

1. **Hero.** `eyebrow: «Манифест»`, h1 «Мессенджер, который не попросит ваш
   паспорт», lead — 2 предложения контекста (без названий конкурентов в
   тексте страницы: Яндекс и Google читают манифест лучше, чем жалобы на
   соседей; контекст даёт ссылка из блога/Habr).
2. **Шесть обещаний** — те же карточки `.feature`, что в about.html, по 2 в
   ряд. В каждой: заголовок-обязательство + один абзац факта.
3. **Блок «Не верьте — проверьте»**: ссылки на privacy.html,
   npm-пакет tarnveil-denoise, публичное зеркало SFU, демо шумодава
   /keyboard-noise-demo.html, SHA-256 установщиков. Это ключевой блок: у
   конкурентов манифест — слова, здесь — ссылки на проверяемое.
4. **Блок «Чего мы не обещаем»** — свёрнутый `<details>`, как сертификат
   Android на about.html. Честность в свёрнутом виде не пугает сканирующего
   глазами, но доступна сомневающемуся.
5. **CTA**: «Открыть веб-версию» + гостевой вход по ссылке как второй пункт.
6. **Schema.org** `WebPage`/`AboutPage`, как у about.html, RU/EN `hreflang`.

### Встройка в существующие страницы

- В `about.html` и `en/about.html`: карточка «Манифест →» первой в сетке
  «Возможности», ссылка на `/manifest.html`.
- В footer всех product-страниц: пункт «Манифест» рядом с «Политикой
  конфиденциальности».
- В `privacy.html`: ссылка «Позиция проекта — /manifest.html» из
  вступления.
- В приложении (экран входа `index.css .auth-features`): плитка «Без ID и
  рекламы — наш манифест» для гостей, открывающих веб-версию.

### SEO и запуск

- `sitemap.xml`: +2 ссылки (RU/EN), пересдать в Яндекс Вебмастере.
- Title: «Манифест TarnVeil — без ID, без рекламы, без слежки за чатами».
- Запускать связкой с Habr-статьёй (у проекта уже есть наброски):
   технический разбор + ссылка на манифест, а не голый пресс-релиз.
- Метрика: цели `manifest_viewed`, `manifest_to_open` (переход к веб-версии
  со страницы манифеста) — по той же схеме, что `guest_started`.

---

## Чек-лист перед публикацией

- [x] «Не просим почту и телефон» — сверить с действующей privacy.html
      (раздел о данных) и формой регистрации. Подтверждено: политика прямо
      говорит, что почта и телефон не запрашиваются.
- [x] «Ключи секретных чатов не передаются оператору» — сверить с
      docs/secret-chats.md и кодом: escrow/admin-обёрток у секретного
      потока нет. Подтверждено аудитом кода; при выходе выпуска из
      docs/archive/secret-chat-recovery-policy-draft.md обновить оба текста.
- [x] «Обычные чаты доступны оператору» — формулировка совпадает по смыслу
      с privacy.html.
- [x] «До 25 участников, экспериментальный» — tarnmedia/README.md:
      «Experimental… rooms of up to 25 participants», `TARNMEDIA_MAX_PEERS_PER_ROOM=25`.
- [x] Ссылки на npm-пакет и зеркало SFU: tarnveil-denoise и tarnmedia
      опубликованы (см. marketing/github-profile-readme.md).
- [x] «Экспорт данных бесплатный» — переформулировано в обещание
      («не будет платной функцией»), а не в факт о существующем экспорте.
- [x] RU/EN версии идентичны по смыслу.
- [x] Дата вступления в силу на странице — правило №6 соблюдено
      (страница датирована 2026-11-21).
- [x] Страницы добавлены в `client/scripts/check-seo.cjs`; `seo:check` проходит.
- [x] Пересдать `sitemap.xml` в Яндекс Вебмастере. Инструмент «Файлы
      Sitemap» 22.11.2026 был у Яндекса в режиме «только для чтения», поэтому
      переобход запущен через «Переобход страниц»: `manifest.html` и
      `en/manifest.html` приняты («В очереди», 22.11.2026) и добавлены в
      отслеживание. Сам sitemap уже зарегистрирован вручную и через robots.txt,
      статус «ок»; число ссылок обновится при следующем обходе.
- [x] Завести цели `manifest_viewed` и `manifest_to_open` в Метрике
      (сделано 22.11.2026 в счётчике 110766970: «Просмотр манифеста» ID
      689682033 и «Переход из манифеста в TarnVeil» ID 689683349,
      условие «содержит»; данные пойдут с первых посещений).
