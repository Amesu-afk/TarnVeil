# TarnVeil: восстановление аккаунта и секретной переписки

Проект от 13 октября 2026 года. Предлагаемая схема ещё не реализована. Текст ниже предназначен для будущего выпуска, а не описывает действующую защиту.

## 1. Что подтверждено в нынешнем коде

- Самостоятельное восстановление работает по коду: `client/src/components/Login.tsx`, `server/src/routes/auth.ts`.
- Нынешний код возвращает одновременно доступ к аккаунту и ключ личной переписки. Эти назначения пока не разделены.
- Клиент хранит копии ключа под паролем и кодом пользователя. Также предусмотрены административные копии текущих и архивных ключей и обёртки Master Key: `client/src/lib/crypto/e2ee.ts`, `server/src/routes/keys.ts`, `server/prisma/schema.prisma`.
- Обычный пароль входа передаётся серверу по защищённому соединению: `client/src/lib/net/api.ts`. Поэтому его нельзя использовать как единственную защиту новой секретной копии, если оператор не должен иметь возможности открыть её.
- Электронная почта, телефон и подтверждение переноса секретных ключей другим устройством в рассмотренном потоке не реализованы.
- Русская и английская политики прямо описывают административное восстановление переписки: `client/public/privacy.html`, `client/public/en/privacy.html`.

## 2. Предлагаемые способы восстановления

| Способ | Доступ к аккаунту и обычным чатам | Секретная история |
| --- | --- | --- |
| Код восстановления аккаунта | Возвращает доступ; код заменяется после использования | Не открывает секретные ключи |
| Подтверждение на ранее доверенном устройстве | Позволяет подтвердить восстановление входа | Отдельное подтверждение может разрешить защищённую передачу ключей, если они сохранились на этом устройстве |
| Административный сброс пароля | Возвращает вход после проверки владения аккаунтом | Не передаёт и не заменяет секретные ключи |
| Отдельный ключ восстановления секретных чатов | Сам по себе не является разрешением войти в аккаунт | Открывает зашифрованную копию секретных ключей после восстановления входа |
| Подтверждённая почта — возможное последующее расширение | Позволяет сбросить пароль по одноразовой ссылке | Не открывает секретные ключи |

Для первого выпуска: оставить восстановление аккаунта по отдельному коду и административный сброс; добавить отдельную зашифрованную копию секретных ключей под случайным ключом восстановления. Следующим шагом добавить перенос с доверенного устройства. Почту сделать необязательной, если этот способ будет востребован.

В интерфейсе использовать разные названия: «Код восстановления аккаунта» и «Ключ восстановления секретных чатов». Дать возможность сохранить их в файл или менеджер паролей. Не предлагать передавать секретный ключ поддержке.

### Требования к разделению доступа

1. Обычный и секретный диалоги с одним контактом имеют отдельные идентификаторы и истории. Тип диалога проверяется при отправке, редактировании, пересылке и загрузке вложений.
2. У новых секретных диалогов отдельные ключи. Ни они, ни ключ их резервной копии не заворачиваются на административный ключ, выданный администратором код или обычный пароль входа, доступный серверу.
3. Ключ восстановления секретной копии генерируется случайно на устройстве. Сервер хранит зашифрованную копию, но не получает секрет для её открытия. Копия содержит также ключи, необходимые для чтения старых сообщений этого секретного режима.
4. Если зашифрованная копия не создана или её секрет утрачен, восстановление возможно лишь с устройства, на котором сохранились нужные ключи. Отсутствие доступной копии нельзя скрывать сообщением «резервная копия готова».
5. Доверие к устройству подтверждается владением секретным ключом и проверяемым защищённым переносом. Обычная сессия, полученная после сброса пароля, не даёт права получать секретные ключи.
6. Сброс пароля не создаёт замену секретного ключа молча. Новый секретный ключ или изменение идентичности отмечаются у обоих собеседников и требуют сверки перед продолжением защищённой переписки.
7. Если ключи недоступны, секретные текст, файлы, голосовые и видеосообщения не отправляются открыто. Поиск выполняется на устройстве. Превью уведомлений не передают поставщику push расшифрованное содержимое и секретные ключи.
8. Коды и ссылки восстановления входа защищаются от перебора, повторного использования и утечки в журналы. Для ссылок устанавливается ограниченный срок действия. После сброса пароля прежние сессии отзываются, пользователь получает оповещение.
9. Администратор восстанавливает вход только при наличии заранее предусмотренного подтверждения владения. Знание логина или публичных сведений об аккаунте не служит таким подтверждением.

## 3. Переход для существующих пользователей

Существующие сообщения, вложения и ключи чтения сохраняются в прежнем формате. Пользователь видит, что это прежняя переписка с прежней схемой восстановления. Новые секретные диалоги начинаются с новых ключей без административных копий.

Не переименовывать прежнюю переписку в новый секретный режим автоматически. Удаление административной копии из работающей базы не отменяет её наличие в старом бэкапе или уже сделанной внешней копии. В этих копиях может сохраниться доступ к прежней переписке, но они не должны содержать новые секретные ключи.

В текущем коде административные пути включают `escrowEncPrivKey`, `adminRecoveryEncPrivKey`, `adminRecoveryCodeSealed`, `MasterKeyWrapper` видов `escrow` и `admin_code` и соответствующие поля `RetiredKey`. Для новой секретной схемы недостаточно очистить одно из этих полей или убрать кнопку в админке.

До выпуска проверить на копии базы чтение прежних сообщений, файлов, ответов и архивных ключей; отдельно проверить восстановление аккаунта, восстановление секретной копии на новом устройстве и отсутствие доступа к ней после административного сброса. Проверить, что старые клиенты не отправляют открытый текст в секретный диалог.

## 4. Проект текста политики на русском языке

Следующие формулировки можно использовать после реализации и проверки описанного поведения. Дата вступления в силу определяется датой выпуска. Они заменяют соответствующие технические абзацы, а не всю политику.

### Личные чаты и доступ к содержимому — разделы 1 и 7

В TarnVeil доступны обычные и секретные личные чаты. Это отдельные переписки с самостоятельными историями сообщений. Тип чата обозначен в интерфейсе.

Обычные чаты обрабатываются сервером для хранения, доставки и синхронизации. Их содержимое технически доступно оператору сервиса. Соединение с сервером защищается TLS. Текст обычных личных сообщений шифруется при хранении с использованием серверного ключа; это не является сквозным шифрованием. Файлы в обычных чатах доступны серверу для обработки и доставки.

В новых секретных чатах текст сообщений и содержимое вложений, включая голосовые и видеосообщения, шифруются на устройствах участников до передачи серверу. Сервер хранит и доставляет зашифрованное содержимое. Ключи этого режима не передаются оператору для административного восстановления.

Сквозное шифрование не скрывает все служебные данные. Для работы сервиса обрабатываются идентификаторы участников и диалогов, время отправки, отметки доставки и прочтения, а также доступные серверу метаданные вложений: имя, тип и размер файла. Обработка IP-адресов, сессий и push-токенов описана в соответствующих разделах политики.

### Восстановление аккаунта и секретных ключей — разделы 5 и 7

Восстановление аккаунта и восстановление секретной переписки — разные действия. Код восстановления аккаунта или административный сброс пароля возвращают возможность войти и пользоваться обычными чатами. Эти способы сами по себе не открывают ключи секретных чатов.

Для секретных чатов пользователь может создать зашифрованную резервную копию ключей. Она шифруется на устройстве отдельным случайным ключом восстановления, который пользователь сохраняет самостоятельно. Серверу и оператору этот ключ не передаётся. Получение доступа к аккаунту не заменяет ключ восстановления.

Если все устройства с нужными ключами утрачены и нет доступной резервной копии вместе с её ключом восстановления, прежнюю секретную историю расшифровать нельзя. Аккаунт при этом можно восстановить отдельно. Сами зашифрованные сообщения не удаляются только из-за сброса пароля.

Если в выпуске реализован перенос с доверенного устройства, добавить: «Пользователь также может восстановить секретные ключи защищённым переносом с ранее доверенного устройства, на котором эти ключи сохранились. Перенос требует отдельного подтверждения и проверки нового устройства».

В обычной работе устройства используют локально сохранённые ключи. На сервер может передаваться только зашифрованная резервная копия новых секретных ключей. Очистка данных приложения удаляет локальные ключи; перед очисткой следует проверить наличие доступной резервной копии и сохранить её ключ восстановления.

### Прежняя переписка — раздел 7

Переписка, созданная до введения нового секретного режима, сохраняет прежнюю схему шифрования и восстановления. Для неё ранее могли создаваться резервные копии ключей, доступные оператору с отдельным административным ключом восстановления. Ограничения нового секретного режима не распространяются задним числом на такие сообщения и копии. Эта переписка обозначена в интерфейсе отдельно от новых секретных чатов.

### Удаление и резервные копии — раздел 8

Удаление аккаунта удаляет его данные и связанные резервные копии ключей из работающего сервиса. Отдельные копии могут сохраняться в аварийных резервных копиях до окончания объявленного срока их хранения. Удаление из работающей базы не означает немедленное исчезновение данных из всех резервных копий.

Копии, сохранённые участниками переписки самостоятельно, например снимки экрана, не контролируются оператором и не удаляются вместе с аккаунтом. Для новых секретных чатов аварийная копия сервиса содержит зашифрованное содержимое и, при её создании пользователем, зашифрованную копию ключей, но не секрет, необходимый для их открытия.

Перед публикацией указать проверенные предельные сроки очистки аварийных копий. Нынешняя политика указывает 14 дней на сервере и до 30 дней вне сервера; соответствующие настройки есть в `deploy/backup.sh` и `deploy/backup-pull.sh`. Фактическое расписание и сроки работы очистки в этой задаче не проверялись. Команда `find -mtime +N` не гарантирует удаление ровно через N суток, поэтому предельный срок нужно согласовать с её реальным поведением.

### Жалобы и модерация — раздел 10

Оператор не получает ключи новых секретных чатов через механизм восстановления аккаунта. Для рассмотрения жалобы участник может самостоятельно передать поддержке выбранные сообщения или снимки экрана. Такое добровольно переданное содержимое становится доступно поддержке для рассмотрения обращения. Оператор не получает автоматический доступ к остальной секретной переписке заявителя.

### Изменения политики и обращения — разделы 12 и 13

При введении новых типов чатов мы публикуем обновлённую политику с датой вступления в силу и показываем в приложении уведомление о том, как изменились шифрование и восстановление. Для существующей переписки отдельно объясняется сохранение прежней схемы.

До публикации нужно указать сведения об операторе и закрытый контакт для обращений о конфиденциальности и восстановлении аккаунта. Ключи восстановления, пароли и содержимое личной переписки не следует размещать в публичных GitHub Issues. Нельзя указывать вымышленный контакт или обещать способ проверки владельца, которого ещё нет.

Если позже добавляется необязательная почта, обновить перечень данных, цель её обработки, сроки хранения и сведения о поставщике почтовой доставки. Нынешнюю фразу «почта не запрашивается» менять одновременно с запуском этой функции.

## 5. Corresponding English policy draft

These paragraphs describe the proposed release, not the current service. Publish them only after the behaviour is implemented and verified. Keep the Russian and English policies consistent.

### Direct chats and access to content — sections 1 and 7

TarnVeil provides ordinary and secret direct chats. They are separate conversations with independent message histories. The chat type is shown in the interface.

Ordinary chats are processed by the server for storage, delivery and synchronisation. Their contents are technically accessible to the service operator. Connections to the server use TLS. The text of ordinary direct messages is encrypted at rest with a server key; this is not end-to-end encryption. Files in ordinary chats are accessible to the server for processing and delivery.

In new secret chats, message text and attachment contents, including voice and video messages, are encrypted on participants' devices before being sent to the server. The server stores and delivers encrypted content. Keys for this mode are not supplied to the operator for administrative recovery.

End-to-end encryption does not conceal all service data. The service processes participant and conversation identifiers, sending times, delivery and read receipts, and attachment metadata available to the server: file name, type and size. IP addresses, sessions and push tokens are covered by the corresponding policy sections.

### Account recovery and secret keys — sections 5 and 7

Recovering an account and recovering secret conversations are separate operations. An account recovery code or an administrative password reset restores sign-in and access to ordinary chats. These methods do not, by themselves, unlock secret-chat keys.

Users may create an encrypted backup of their secret-chat keys. It is encrypted on the device with a separate randomly generated recovery key which users keep themselves. This recovery key is not sent to the server or operator. Regaining account access does not replace it.

If all devices holding the necessary keys are lost and no accessible backup and its recovery key remain, the previous secret history cannot be decrypted. The account may still be recovered separately. Encrypted messages are not deleted merely because the password was reset.

If trusted-device transfer is implemented in the release, add: “Users may also recover secret keys through a protected transfer from a previously trusted device that still holds those keys. Transfer requires separate approval and verification of the new device.”

During normal use, devices use locally stored keys. Only an encrypted backup of new secret keys may be sent to the server. Clearing application data deletes local keys; users should check that an accessible backup exists and keep its recovery key before clearing data.

### Earlier conversations — section 7

Conversations created before the new secret mode retain their previous encryption and recovery arrangements. Backup keys recoverable by the operator with a separate administrative recovery key may previously have been created for these conversations. The restrictions of the new secret mode do not apply retroactively to those messages or copies. Earlier conversations are identified separately from new secret chats in the interface.

### Deletion, complaints and policy updates — sections 8, 10, 12 and 13

Deleting an account removes its data and associated key backups from the running service. Copies may remain in disaster-recovery backups until the stated retention period expires. Deletion from the live database does not mean immediate deletion from every backup. Copies kept independently by participants, such as screenshots, are not controlled by the operator and are not deleted with the account. For new secret chats, disaster-recovery backups contain encrypted content and any user-created encrypted key backup, but not the recovery secret needed to open it.

The operator does not obtain new secret-chat keys through account recovery. Participants may voluntarily supply selected messages or screenshots when filing a complaint. That supplied material becomes available to support for handling the complaint; this does not give the operator automatic access to the remaining secret conversation.

When introducing new chat types, we publish an updated policy with its effective date and show an in-app notice explaining changes to encryption and recovery. The previous arrangements for existing conversations are explained separately.

Before publication, supply accurate operator details, a private contact channel and verified maximum backup-deletion periods. Users should not post recovery keys, passwords or private conversation contents in public GitHub Issues. Optional email recovery requires corresponding updates to the data categories, purpose, retention and email-delivery provider disclosures.

## 6. Источники и границы проверки

- Текущие русская и английская политики, код входа, восстановления, ключей и скрипты резервного копирования изучены локально. Новый секретный режим и новые способы восстановления не реализованы и не испытаны в этой задаче.
- [OWASP: Forgot Password Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html) — ограничения срока действия ссылок, одноразовое применение, защита от перебора, оповещения и отзыв сессий.
- [Signal: Secure Backups](https://support.signal.org/hc/en-us/articles/9708267671322-Signal-Secure-Backups) — пример резервной копии, которую сервис не может открыть без пользовательского ключа. Это пример модели доверия, а не описание нынешнего TarnVeil.
- Этот файл является проектом технических разделов политики и требований к поведению продукта. Он не подтверждает соответствие всей политики требованиям конкретной юрисдикции; правовое основание обработки, реквизиты оператора и территориальные требования здесь не устанавливались.
