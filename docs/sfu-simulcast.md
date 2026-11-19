# Simulcast и выбор слоя в TarnMedia

Статус: реализовано, идёт ручная проверка на устройствах. Ветка
`feat/sfu-simulcast`. Текущий SFU отправляет единственное кодирование издателя
каждому подписчику; fan-out уже изолирован (свой `TrackLocalStaticRTP` + очередь
на подписчика), но выбора слоя и оценки полосы нет.

## Результат Спайка 0 (18.11.2026)

Проверено вживую: Chrome (canvas-дорожка 640×360, без камеры) + Pion.

**A — SFU предлагает recvonly с `a=simulcast:recv q;h;f`:**

- Chrome принимает offer и отправляет видео, но **одним потоком**;
- `getParameters().encodings` не содержит `rid`;
- Pion получает `OnTrack` с `rid=""`.

**B — клиент предлагает `sendEncodings` (q/h/f), SFU отвечает:**

- Chrome кладёт в offer `a=simulcast:send` и три RID;
- Pion отвечает `a=rid:q recv`, `a=rid:h recv`, `a=rid:f recv`,
  `a=simulcast:recv q;h;f` и 14 ICE-кандидатов;
- Pion вызывает `OnTrack` отдельно на `rid="q"` и `rid="h"` со своими SSRC;
- `f` в первом прогоне не отправлялся (браузер держал верхний слой), но был
  согласован и виден в outbound-статистике с `rid="f"`.

**Решение: вариант B.** Публикующий клиент становится офферором для медиа-слотов,
SFU — ответчиком. Это меняет `join`/`syncPeer`: нельзя оставлять текущий
SFU-offer с recvonly-слотами.

Следствия для реализации:

- в `authenticate` клиент сообщает `publish: true` (новый протокол);
- сервер для такого клиента не добавляет recvonly-слоты и не шлёт первый offer,
  а ждёт `publish_offer` с SDP и картой `mid → source`;
- SFU отвечает `publish_answer`, после чего сам предлагает downstream-дорожки
  (offer SFU → answer клиента);
- нужна защита от glare: клиентский publish-offer и SFU downstream-offer не
  должны пересекаться; проще всего не начинать downstream-sync до
  `publish_answer`;
- старые клиенты без `publish` идут прежним путём (SFU-offer, один слой).

## Реализация (18.11.2026)

**Протокол.** `protocolVersion` остаётся 1; новые поля аддитивные, поэтому старый
клиент и новый сервер (и наоборот) не ломаются.

- `authenticate`: `{token, publish: true, simulcast: true}`. `simulcast` клиент
  опускает на Android/WebView, где три кодирования ненадёжны.
- `authenticated`: `{protocolVersion: 1, publish: bool, simulcast: bool,
  simulcastLayers: [{rid, bitrate}]}`. `publish` означает, что сервер умеет
  клиентский offer; `simulcastLayers` — те же пороги, по которым сервер выбирает
  слой, чтобы клиент кодировал слои с теми же битрейтами.
- `publish_offer`: `{sdp, midToSource: {"0": "microphone", ...}}`.
- `publish_answer`: `{sdp}` — **после** ICE gathering, одним SDP со всеми
  кандидатами.
- downstream: прежние `tracks` + `offer`, затем `answer` клиента.

**Glare.** Сервер не начинает downstream-переговоры, пока не отправлен
`publish_answer` (`peer.publishReady`); `syncPeer` в это время только запоминает
снимок в `syncDirty`. Клиент отвергает downstream-`offer` до `publish_answer`.
`publish_offer`, пришедший не в состоянии `stable`, отклоняется: клиент повторяет
его после ответа, а не наслаивает два offer. `TARNMEDIA_SIMULCAST=off` полностью
возвращает прежний путь: `publish` игнорируется, сервер сам присылает recvonly-
offer.

**Клиент.** `startPublishNegotiation` создаёт четыре sendonly-слота и
`sendEncodings`: камера `q/h/f` (по умолчанию 150/400/1200 кбит/с,
`scaleResolutionDownBy` 4/2/1), экран `h/f` (средний слой — половина настроенного
потолка). Битрейты берутся из `simulcastLayers` в `authenticated`, поэтому смена
`TARNMEDIA_SIMULCAST_LAYERS` не требует пересборки клиента. Если `sendEncodings`
не поддержан, слот создаётся без него и публикуется один слой; `midToSource`
строится после `setLocalDescription`, когда браузер выдал mid.
После `publish_answer` слоты переводятся в `sendrecv` — так SFU может
переиспользовать m-line под downlink, как в старом пути. `replaceTrack` при смене
камеры/экрана применяется ко всем кодированиям автоматически.

**Сервер.** Для видео с непустым `TrackRemote.RID()` создаётся одна логическая
дорожка `owner:source:<ssrc первого слоя>`; RID-дорогки лежат в
`simulcastSource.layers`. Каждый слой читается своим циклом, но downstream-дорожка
и sink — одни на источник. Каждый подписчик выбирает слой сам, поэтому в
`pushLayer` отбрасывается всё, кроме целевого RID.

- Старт — `h`. Sink создаётся сразу после первого OnTrack, а Pion может
  объявить `f` раньше `h`; поэтому селектор до 500 мс ждёт `h` и не отправляет
  пробный `f`, после чего падает на самый доступный слой. Лишнего перехода
  `f → h` на входе больше нет.
- Пока keyframe целевого слоя не пришёл, продолжается текущий слой: это
  выбрано вместо паузы, чтобы не замораживать картинку.
- Деградация — по переполнению очереди sink, по потере в receiver report
  подписчика (>5 %) и по REMB ниже бюджета слоя. Вниз сразу, но не чаще одного
  переключения в 2 с.
- Рост — при запасе REMB, а если REMB не приходит (Chrome в ручном прогоне
  присылал только receiver reports и TWCC), по 8 с без потерь и дропов. Слой,
  с которого пришлось уйти из-за давления, не пробуется 30 с, иначе канал, где
  помещается `h`, но не `f`, переключался бы туда-обратно каждые несколько
  секунд.
- Полоса на подписчика: Pion GCC (`SendSideBWE`) на PeerConnection. На
  исходящие пакеты добавляется transport-wide CC extension, feedback читается
  из RTCP; оценка делится между видео-дорожками (камера и экран) и обновляет
  бюджет селектора не чаще раза в 500 мс. Начальная оценка 800 кбит/с, потолок
  8 Мбит/с. Запас 10 % в селекторе покрывает звук и служебный трафик. Если
  feedback пропал на 3 с, селектор возвращается к receiver reports и очередям.
- Слой, замолчавший более чем на 2 с, исключается из выбора, но не удаляет
  источник: включённое кодирование возвращается без нового OnTrack.
- Перезапись: `outSSRC` стабилен на sink, `sequence` инкрементируется на каждый
  отправленный пакет (включая переход через границу слоя), timestamp
  пересчитывается так, чтобы новый слой начинался через один кадр (3000 тиков
  90 кГц) после последнего выходного. Первый пакет идёт без сдвига.
- Keyframe распознаётся для VP8 (payload descriptor + P bit), VP9 (B/P) и H.264
  (IDR NAL). Неизвестный кодек считается декодируемым, чтобы переключение не
  зависло навсегда.
- REMB и receiver reports читаются из RTCP подписчика; дропы считаются на
  sink-очереди.
- Метрики: `tarnmedia_simulcast_switches_total`,
  `tarnmedia_remb_received_total`, `tarnmedia_simulcast_layer{layer="q|h|f"}`,
  `tarnmedia_simulcast_waiting_keyframe`, `tarnmedia_simulcast_wait_seconds`
  (самое долгое текущее ожидание keyframe), `tarnmedia_twcc_received_total`,
  `tarnmedia_simulcast_bwe_active`, `tarnmedia_simulcast_bwe_target_bps` и
  `tarnmedia_simulcast_bwe_target_min_bps` (худший подписчик).

**Уточнения плана.**

- Sequence/timestamp/SSRC переписываются только для simulcast-видео. Звук и
  одиночное видео идут прежним путём: у них нет смены слоя, а лишняя перезапись
  скрыла бы потери от браузера.
- `Pion` всё равно подставляет SSRC своего binding'а при `WriteRTP`, поэтому
  стабильность SSRC обеспечивается и им; rewriter нужен ради sequence/timestamp.
- `TARNMEDIA_SIMULCAST` по умолчанию `on`; старые клиенты от этого не страдают.
- Экран получает два RID (`h`/`f`), камера три (`q`/`h`/`f`).

**Тесты.** `go test ./...`: группировка RID, rewriter (непрерывность sequence,
timestamp на смене слоя), keyframe VP8/VP9/H.264, селектор (старт, ожидание `h`,
REMB, гистерезис, исчезновение слоя, cooldown, рост по receiver reports),
применение RR-loss и REMB из wire-формата RTCP, метрики слоя и ожидания
keyframe, свежесть и разделение бюджета GCC, приём transport-wide feedback
интерсептором, запрет downstream-offer до `publish_answer`, публикационный
handshake (ответ после gathering, `a=simulcast:recv`) и откат при
`TARNMEDIA_SIMULCAST=off`. Клиент: `vitest` на sendEncodings, `midToSource`,
бюджеты слоёв из `authenticated`, однослойный Android-путь и порядок
`publish_answer`/downstream-offer.

**Ручной прогон (Chrome + `client/test/tarnmedia-smoke.html`).** Локальный
TarnMedia, два headless Chrome: alice публикует canvas 1280×720 с тремя
`sendEncodings`, bob подписывается.

- в offer alice `a=simulcast:send q;h;f`; в ответе SFU
  `a=simulcast:recv q;h;f` и `a=rid:q recv`;
- bob сразу начинает на `h` (640×360), пробный `f` не пересылается и лишнего
  перехода `f → h` нет; через 8 с bob получает `f` (1280×720);
- выключение кодирования `f` у alice: через ~2 с bob на `h`; включение обратно:
  через 8 с снова `f`;
- SSRC у bob не меняется через все переключения, `packetsLost = 0`;
- `tarnmedia_simulcast_layer{layer="f"}` показывает 1, `waiting_keyframe = 0`;
- **реальные потери**: сборка с `-tags simulcastloss` и
  `POST /v1/test/simulcast-loss {"percent":12}` даёт `packetsLost = 23`, bob
  уходит на `h` (счётчик переключений +1). GCC видит эти потери: оценка падает
  с ~4.19 до ~1.96 Мбит/с; после снятия потерь она возвращается к потолку, bob
  снова на `f` через cooldown 30 с и остаётся там как минимум 20 с без новых
  переходов. Инжектор стоит в самом внутреннем writer'е — **после**
  transport-cc extension и записи в GCC, поэтому для оценки это эквивалент
  потерь на транспорте;
- Chrome в этом прогоне **не прислал ни одного REMB** (`tarnmedia_remb_received_total = 0`):
  рост и деградация шли по receiver reports, тишине слоя и инжектированным
  потерям. REMB-only вариант на практике не поднимает слой;
- transport-wide CC работает: `tarnmedia_twcc_received_total` растёт,
  `tarnmedia_simulcast_bwe_active = 2` (у обоих пиров есть медиа), оценка GCC
  поднимается до ~4.6 Мбит/с. Селектор получает её как бюджет;
- три пира и screen share: bob и carol одновременно получают камеру и экран
  (1280×720 каждая дорожка), `tarnmedia_simulcast_layer{layer="f"} = 4`
  (две видео-дорожки у двух подписчиков), оценка GCC ~6 Мбит/с;
- `TARNMEDIA_SIMULCAST=off`: клиент видит отсутствие `publish` в
  `authenticated`, идёт старым путём, offer без simulcast, видео доходит одним
  слоем.

Loss-инжектор и маршрут `/v1/test/simulcast-loss` входят только в сборку с
`-tags simulcastloss`; в обычный и релизный бинарник они не компилируются.

**netem + TURN.** Два браузера на Windows, SFU и Pion TURN в WSL2. Клиент
работает relay-only (`iceTransportPolicy: relay`) через
`turn:127.0.0.1:3478?transport=tcp`; TURN релеит на SFU по loopback. `tc netem
loss 15%` на `lo` даёт настоящие потери на пути SFU → TURN: оценка GCC падает
с 3.44 до 0.1 Мбит/с, bob уходит на `q` (320×180), `packetsLost = 53`; после
снятия потерь — снова `f`, 20 с без переключений. TURN-сервер (Pion) и
бинарники прогона лежат в `D:\RuDiscord_test\.tmp\sfu-netem`, в репозиторий не
входят.

## Цель

- Клиент публикует камеру и экран в 2–3 кодирования (RID-слои).
- SFU принимает все слои, выбирает один слой на подписчика и переключает его
  без разрыва декодера.
- На выходе у подписчика стабильные SSRC, sequence number и timestamp, даже
  когда источник слоя меняется.
- Есть деградация до одного слоя для старых клиентов и при отключённой фиче.

## Ключевой риск: направление переговоров

Сейчас SFU создаёт recvonly-слоты (микрофон, камера, экран, звук экрана) в
своём offer, клиент отвечает и делает `replaceTrack`. Simulcast по RFC 8853
объявляет **отправитель**: в SDP должны быть `a=simulcast:send q;h;f` и
`a=rid:... send`. Chrome не обязан уметь добавлять simulcast в answer на
recvonly-offer.

**Спайк 0 (обязателен до кода):**

1. Собрать минимальную страницу с `RTCPeerConnection` и Pion-сервером.
2. Вариант A: SFU предлагает recvonly с `a=simulcast:recv q;h;f` и RID-
   расширением; проверить, приходит ли от Chrome answer с тремя RID.
3. Вариант B: клиент создаёт offer с `addTransceiver(track, { sendEncodings })`,
   SFU отвечает. Проверить, видит ли Pion три `TrackRemote` с разными `RID()`.
4. Зафиксировать результат в этом файле. Если A не работает — переходим на B:
   публикующий клиент становится офферором для медиа-слотов, SFU — ответчиком.
   Это меняет `join`/`syncPeer`, поэтому делать до клиентской части.

## Клиент

- Камера: `addTransceiver(track, { direction: 'sendonly', sendEncodings: [...] })`
  с тремя слоями:
  - `q` — 1/4 разрешения, ~150 кбит/с;
  - `h` — 1/2, ~400 кбит/с;
  - `f` — полное, до 1.2 Мбит/с.
- Экран: 2 слоя (текст читается уже на среднем), `q`/`f` или `h`/`f`.
- `maxFramerate`: 30 для камеры, настройка экрана для screen.
- `replaceTrack` при смене камеры/устройства должен применяться ко всем
  кодированиям (Chrome это поддерживает).
- Capability в handshake: `supportsSimulcast: true`. Клиент без флага получает
  один слой, как сейчас.
- Если `sendEncodings`/RID не поддержаны — откат на один слой, звонок важнее.
- Не включать simulcast для микрофона и звука экрана.

## Сервер: приём и группировка

- `TrackRemote.RID()` даёт слой. Группировать удалённые дорожки по
  `(ownerID, source)`; внутри — карта `rid -> *webrtc.TrackRemote`.
- `room.tracks` ключуется `owner:source:<ssrc>`. Для simulcast это SSRC первого
  слоя, а не свойство каждого пакета: логическая дорожка остаётся одна (формат ID
  сохранён), а слои живут внутри `simulcastSource`.
- `forward` для каждого слоя читает RTP, но downstream-дорожка одна на
  `(owner, source)`, а не на слой.
- Один слой может замолчать (камера переключилась) — не удалять весь источник,
  пока живы другие RID.

## Сервер: перезапись пакета

На каждого подписчика (sink) завести состояние:

- `outSSRC` — стабильный, выделяется один раз на `(track, subscriber)`;
- `seq uint16` — инкремент на каждый отправленный пакет;
- `tsOffset uint32` — сдвиг входного timestamp к выходному;
- `lastInTS`, `lastOutTS`;
- `targetRID`, `currentRID`, `waitingKeyFrame bool`.

Порядок отправки:

1. Пакет выбранного слоя копируется (не мутировать общий `[]byte`).
2. `SSRC = outSSRC`.
3. `SequenceNumber = seq; seq++`.
4. `Timestamp = inTS + tsOffset`.
5. PayloadType — PT подписчика (если у слоёв/трансиверов он разный).
6. Только после этого `rtp.Packet.Marshal()` и enqueue.

Переключение слоя:

1. Выбрать новый RID, выставить `waitingKeyFrame = true`, отправить PLI в этот
   слой (через `keyFrameGate`).
2. Пока не пришёл keyframe целевого слоя — пакеты не отправлять (или
   продолжать старый слой до первого keyframe нового; выбрать одно и
   зафиксировать в тесте).
3. На keyframe: пересчитать `tsOffset = lastOutTS + frameDelta - inTS`, чтобы
   timestamp оставался монотонным; сбросить `seq`? Нет — sequence должен быть
   непрерывным.
4. `currentRID = targetRID`.

## Выбор слоя

Первый вариант — без полноценного GCC:

- Старт: `h`.
- Сигналы деградации: переполнение очереди sink (`subscriberDrops`), REMB ниже
  порога слоя, устойчивый рост задержки.
- Сигналы роста: 5–10 секунд без дропов и запас по REMB.
- Гистерезис: не чаще одного переключения в 2 секунды, вверх — только после
  keyframe, вниз — можно сразу.
- Порог слоя брать из конфигурации `TARNMEDIA_SIMULCAST_LAYERS` (например,
  `q=150000,h=400000,f=1200000`), чтобы сервер и клиент не разъезжались.

Полноценный congestion control (TWCC → оценка полосы → выбор слоя) — следующий
этап. Сначала нужно проверить, что Pion-интерсептор TWCC отдаёт feedback,
пригодный для чтения на SFU. Если нет — начать с REMB + queue pressure.

## Совместимость и откат

- `TARNMEDIA_SIMULCAST=off` — сервер ведёт себя как сегодня.
- Клиент без capability — один слой.
- Старые записи `tracks`/`trackID` в SDP: сохранить формат ID
  `owner:source:<outSSRC>`; подписчик по-прежнему связывает дорожку с
  участником и источником.
- Откат — деплой предыдущей сборки; медиа-сессии переподключатся.

## Тесты

Юнит (Go):

- группировка RID и выбор слоя;
- rewriter: непрерывность seq, монотонность timestamp, смена SSRC один раз;
- ключевой кадр: до него пакеты не уходят, после — уходят с новым offset;
- гистерезис и запрет частых переключений.

Интеграция:

- Pion-пир публикует 3 RID-дорожки; второй пир подписывается; проверить
  стабильность SSRC и переключение по команде.
- Старый клиент без RID — одна дорожка.

Ручная проверка:

- `client/test/tarnmedia-smoke.html` с simulcast; `chrome://webrtc-internals`:
  outbound-rtp qualityLimitationReason, SSRC не меняется, слой переключается;
- два физических устройства в разных сетях, падение полосы (tc/netem или
  отключение Wi-Fi), возврат на верхний слой.

## Порядок работ

1. ✅ Спайк переговоров (A/B) и фиксация результата здесь.
2. ✅ Сервер: группировка RID, логическая дорожка, rewriter, тесты (без клиента
   можно тестировать синтетическими RTP).
3. ✅ Клиент: `sendEncodings`, capability, откат.
4. ✅ Выбор слоя: старт `h`, деградация по дропам/REMB, гистерезис.
5. ✅ `tarnmedia_simulcast_switches_total`, `tarnmedia_remb_received_total`,
   `tarnmedia_simulcast_layer{layer}`, `tarnmedia_simulcast_waiting_keyframe`,
   `tarnmedia_simulcast_wait_seconds`, `tarnmedia_twcc_received_total`,
   `tarnmedia_simulcast_bwe_active`, `tarnmedia_simulcast_bwe_target_bps`.
6. Частично: прогоны Chrome (simulcast, откат, 12 % потерь) пройдены; остались
   два физических устройства в разных сетях и проверка откат-флага в проде.
   README/SECURITY обновлены.
7. ✅ GCC/TWCC на подписчика: transport-cc extension, `SendSideBWE` на
   PeerConnection, общий бюджет на видео-дорожки, fallback на RR. Netem через
   TURN: 15 % потерь → GCC 0.1 Мбит/с, `q`, восстановление на `f`.
8. ✅ Screen share и несколько подписчиков: три пира, камера и экран у двух
   подписчиков, независимые селекторы.

Осталось: два физических устройства в разных сетях, Android
WebView/Safari/Firefox, ICE restart и повторный publish_offer, нагрузочный тест и
решение по единому rewriter'у для аудио/одиночного видео.

## Что не входит

- SVC (VP9/AV1 spatial layers) — только RID-simulcast.
- Запись, транскодинг, серверный микс.
- Гарантии качества на мобильных WebView: там simulcast может быть недоступен,
  останется один слой.
