# Политика: секретные чаты и восстановление — финальный текст

Статус: **готово к публикации после заполнения плейсхолдеров**. Не опубликовано.
Источник требований — `docs/archive/secret-chat-recovery-policy-draft.md` (анализ от 13.10).
Текст ниже отражает то, что реально работает в 4.0.6 и проверено по коду 22.11.2026.

Плейсхолдеры: `{{ОПЕРАТОР}}` — сведения об операторе сервиса, `{{КОНТАКТ}}` — закрытый
контакт для обращений о конфиденциальности и восстановлении. Без них публиковать нельзя.

Что НЕ обещать в тексте (не реализовано или реализовано иначе):

- перенос ключей секретных чатов с доверенного устройства — QR-вход переносит только
  ключ обычной переписки (Master Key), SMK секретных чатов не покидает устройство;
- почтовое восстановление — почта не запрашивается;
- смену/перевыпуск секретной пары ключей — функции нет; код восстановления
  перевыпускается, ключ пары при этом остаётся прежним;
- срок хранения бэкапов ровно 14/30 дней — фактический предел 15/31 сутки
  (`find -mtime +14/+30`), поэтому формулировка ниже это учитывает.

## 1. Русский текст

### Личные чаты и доступ к содержимому — разделы 1 и 7

В TarnVeil доступны обычные и секретные личные чаты. Это отдельные переписки с
самостоятельными историями сообщений. Тип чата обозначен в интерфейсе.

Обычные чаты обрабатываются сервером для хранения, доставки и синхронизации. Их
содержимое технически доступно оператору сервиса. Соединение с сервером защищается TLS.
Текст обычных личных сообщений шифруется при хранении с использованием серверного ключа;
это не является сквозным шифрованием. Файлы в обычных чатах доступны серверу для
обработки и доставки.

В секретных чатах текст сообщений и содержимое вложений, включая голосовые и
видеосообщения, шифруются на устройствах участников до передачи серверу. Сервер хранит
и доставляет зашифрованное содержимое. Ключи этого режима не передаются оператору для
административного восстановления.

Сквозное шифрование не скрывает все служебные данные. Для работы сервиса обрабатываются
идентификаторы участников и диалогов, время отправки, отметки доставки и прочтения, а
также доступные серверу метаданные вложений: имя, тип и размер файла. IP-адреса, сессии
и push-токены описаны в соответствующих разделах политики.

### Восстановление аккаунта и ключей секретных чатов — разделы 5 и 7

Восстановление аккаунта и восстановление секретной переписки — разные действия. Код
восстановления аккаунта или административный сброс пароля возвращают возможность войти
и пользоваться обычными чатами. Эти способы сами по себе не открывают ключи секретных
чатов.

Для секретных чатов пользователь может создать резервную копию ключей. Она шифруется на
устройстве отдельным случайным ключом восстановления секретных чатов, который
пользователь сохраняет самостоятельно. Серверу и оператору этот ключ не передаётся.
Получение доступа к аккаунту не заменяет ключ восстановления. Ключ можно перевыпустить в
настройках: прежний перестаёт работать, а ключ пары и переписка остаются прежними.

Если все устройства с нужными ключами утрачены и нет доступной резервной копии вместе с
её ключом восстановления, прежнюю секретную переписку расшифровать нельзя. Аккаунт при
этом можно восстановить отдельно. Сами зашифрованные сообщения не удаляются из-за сброса
пароля.

В обычной работе устройства используют локально сохранённые ключи. На сервер передаётся
только зашифрованная резервная копия ключей. Очистка данных приложения удаляет локальные
ключи; перед очисткой следует убедиться, что доступная копия и её ключ сохранены.

### Прежняя переписка — раздел 7

Переписка, созданная до введения секретного режима, сохраняет прежнюю схему шифрования и
восстановления. Для неё ранее могли создаваться резервные копии ключей, доступные
оператору с отдельным административным ключом восстановления. Ограничения секретного
режима не распространяются на такие сообщения задним числом. Эта переписка обозначена в
интерфейсе отдельно от секретных чатов.

### Удаление и резервные копии — раздел 8

Удаление аккаунта удаляет его данные и связанные резервные копии ключей из работающего
сервиса. Отдельные копии могут сохраняться в аварийных резервных копиях не более
15 суток на сервере и до 31 суток вне сервера. Удаление из работающей базы не означает
немедленное исчезновение данных из всех резервных копий.

Копии, сохранённые участниками переписки самостоятельно, например снимки экрана, не
контролируются оператором и не удаляются вместе с аккаунтом. Для секретных чатов
аварийная копия сервиса содержит зашифрованное содержимое и, при её создании
пользователем, зашифрованную копию ключей, но не секрет, необходимый для их открытия.

### Жалобы и модерация — раздел 10

Оператор не получает ключи секретных чатов через механизм восстановления аккаунта. Для
рассмотрения жалобы участник может самостоятельно передать поддержке выбранные сообщения
или снимки экрана. Такое добровольно переданное содержимое становится доступно поддержке
для рассмотрения обращения. Оператор не получает автоматический доступ к остальной
секретной переписке заявителя.

### Изменения политики и обращения — разделы 12 и 13

При введении новых типов чатов мы публикуем обновлённую политику с датой вступления в
силу и показываем в приложении уведомление о том, как изменились шифрование и
восстановление. Для существующей переписки отдельно объясняется сохранение прежней схемы.

Оператор: {{ОПЕРАТОР}}. Обращения по вопросам конфиденциальности и восстановления:
{{КОНТАКТ}}. Ключи восстановления, пароли и содержимое личной переписки не следует
размещать в публичных GitHub Issues.

## 2. English text

### Direct chats and access to content — sections 1 and 7

TarnVeil provides ordinary and secret direct chats. They are separate conversations with
independent message histories. The chat type is shown in the interface.

Ordinary chats are processed by the server for storage, delivery and synchronisation. Their
contents are technically accessible to the service operator. Connections to the server use
TLS. The text of ordinary direct messages is encrypted at rest with a server key; this is
not end-to-end encryption. Files in ordinary chats are accessible to the server for
processing and delivery.

In secret chats, message text and attachment contents, including voice and video messages,
are encrypted on participants' devices before being sent to the server. The server stores
and delivers encrypted content. Keys for this mode are not supplied to the operator for
administrative recovery.

End-to-end encryption does not conceal all service data. The service processes participant
and conversation identifiers, sending times, delivery and read receipts, and attachment
metadata available to the server: file name, type and size. IP addresses, sessions and push
tokens are covered by the corresponding policy sections.

### Account recovery and secret-chat keys — sections 5 and 7

Recovering an account and recovering secret conversations are separate operations. An
account recovery code or an administrative password reset restores sign-in and access to
ordinary chats. These methods do not, by themselves, unlock secret-chat keys.

Users may create an encrypted backup of their secret-chat keys. It is encrypted on the
device with a separate randomly generated secret-chat recovery key which users keep
themselves. This recovery key is not sent to the server or operator. Regaining account
access does not replace it. The key can be reissued in settings: the previous one stops
working, while the chat key pair and the conversation remain the same.

If all devices holding the necessary keys are lost and no accessible backup and its
recovery key remain, the previous secret history cannot be decrypted. The account may still
be recovered separately. Encrypted messages are not deleted merely because the password
was reset.

During normal use, devices use locally stored keys. Only an encrypted backup of the keys may
be sent to the server. Clearing application data deletes local keys; users should check
that an accessible backup exists and keep its recovery key before clearing data.

### Earlier conversations — section 7

Conversations created before the secret mode retain their previous encryption and recovery
arrangements. Backup keys recoverable by the operator with a separate administrative
recovery key may previously have been created for these conversations. The restrictions of
the secret mode do not apply retroactively to those messages or copies. Earlier
conversations are identified separately from secret chats in the interface.

### Deletion, complaints and policy updates — sections 8, 10, 12 and 13

Deleting an account removes its data and associated key backups from the running service.
Copies may remain in disaster-recovery backups for no more than 15 days on the server and
31 days off the server. Deletion from the live database does not mean immediate deletion
from every backup.

Copies kept independently by participants, such as screenshots, are not controlled by the
operator and are not deleted with the account. For secret chats, disaster-recovery backups
contain encrypted content and any user-created encrypted key backup, but not the recovery
secret needed to open it.

The operator does not obtain secret-chat keys through account recovery. Participants may
voluntarily supply selected messages or screenshots when filing a complaint. That supplied
material becomes available to support for handling the complaint; this does not give the
operator automatic access to the remaining secret conversation.

When introducing new chat types, we publish an updated policy with its effective date and
show an in-app notice explaining changes to encryption and recovery. The previous
arrangements for existing conversations are explained separately.

Operator: {{OPERATOR}}. Privacy and recovery enquiries: {{CONTACT}}. Users should not post
recovery keys, passwords or private conversation contents in public GitHub Issues.

## 3. Чек-лист публикации

1. Вписать `{{ОПЕРАТОР}}`/`{{КОНТАКТ}}` (RU) и `{{OPERATOR}}`/`{{CONTACT}}` (EN).
2. Решить про одноразовое уведомление в приложении: сейчас есть постоянный баннер
   секретного чата. Если его недостаточно — добавить разовое уведомление при первом
   входе в секретный чат и только потом обещать его в разделе 12.
3. Проверить на копии базы и на реальных устройствах: восстановление ключа секретных
   чатов на новом устройстве; отсутствие доступа к секретам после админ-сброса пароля;
   сервер отклоняет открытый текст в секретном потоке (это уже покрыто тестами);
   чтение прежних сообщений, файлов и архивных ключей.
4. Перенести тексты в `client/public/privacy.html` и `client/public/en/privacy.html`,
   заменив соответствующие абзацы разделов 1, 5, 7, 8, 10, 12, 13; обновить дату
   вступления в силу.
5. Проверить, что в политике нет обещания переноса ключей секретных чатов с доверенного
   устройства и почтового восстановления.
6. Прогнать `npm --prefix client run i18n:check-en` (политика — статические страницы,
   каталог не затрагивает, но релиз собирается целиком).
