# SmartNet AEC shadow v1 — 29.11.2026

Статус: research only. Production-тракт и веса не изменяются.

Итог 30.11.2026: оба прогона завершились **NO-GO**.

Browser shadow: AEC даёт сильное echo-only подавление и чистый disappearance/noise-only, но не проходят p95/p99 (6/10 ms при gate 3/5), 10-минутный drift AudioContext (−243.2 samples), drift decoded reference (+480 samples), no-echo SmartNet parity при активном VAD, direct double-talk 11.536 dB при gate 15 и 100 lifecycle cycles.

Offline shadow: 123 сцены, no-echo 27/27 побитово точных, direct echo-only ERLE проходит; не проходят near-speech, double-talk direct/room, room ERLE, disappearance, target-silent ratio, AEC p95/p99 и SmartNet p95 ratio. Экстремальные target-silent значения (+228/+253 dB) получены при делении на цифровой ноль baseline и не являются слышимым ухудшением на 228 дБ, но frozen ratio-gate остаётся проваленным.

Кандидат остаётся research-only. Production-тракт и веса не изменялись.

## Кандидат

`client/scripts/voice-robustness/shared-selected-delay-return.ts` — поздний наследник Fast v6 с uncertainty-selected delay guard. Он не принят в production: известны рост noise-only controls и нерешённое подавление фонового голоса. Для исследования восстановлен только research-only `aecFft.ts` с историческим классом Fft; production GTCRN-тракт не возвращается и `client/src` не импортирует этот shim.

Проверяется только в shadow-ветке перед текущим `smartnet-v54-clicks-v1` с `protect12-bounded-v1` и `pauseSuppression: true`. Старые результаты на `v54-psa` не переносятся автоматически.

## Схема

```text
raw captured mic
  -> A: current SmartNet -> current output -> sender
  -> B: fixed 480-sample bridge -> shared-selected-delay AEC
       -> same current SmartNet -> recorder only
```

Reference:

```text
one decoded remote microphone MediaStreamTrack
  -> MediaStreamAudioSourceNode (shared 48 kHz AudioContext)
     -> existing analyser / HTML audio decoder
     -> AEC reference input only
```

Ограничения первого опыта:

- один remote microphone track;
- volume = 1, не deafened, не feedbackDucked;
- без screenAudio и self-downlink;
- HTML audio renderer остаётся живым для decoder lifecycle;
- AEC output не подключается к destination/remote gain и не отправляется в звонок;
- Android не затрагивается;
- при mute/deafen/feedback duck/volume switch/output device/track/mic/model change — bypass или полный reset.

## Замороженные gates

- No-echo normal/quiet/silence: после компенсации 480 samples AEC output побитово равен dry input; SmartNet A/B ветки также bit-exact.
- Near-speech: ни одного 100 ms или whole-phrase full-error regression >0.2 dB; projected voice gain >= −1 dB.
- Double-talk: каждая fresh direct-сцена >=15 dB full-error improvement, каждая room >=10 dB; projected gain >= −1 dB.
- Echo-only: direct ERLE >=15 dB, room >=10 dB в каждой заранее заданной паузе.
- Disappearance: release lag <=0.5 s, post-window ERLE >=20 dB; ни одного 100 ms окна с ростом RMS/peak >0.2 dB после отключения эха.
- Noise-only: colored noise, fan, soft/strong clicks, nonlinear echo — рост RMS/peak <=0.2 dB во всех окнах.
- Latency: ровно 480 samples / 10 ms; candidate budget 2832 samples / 59 ms до кодека; clock drift <=1 sample за 10 минут.
- CPU/runtime: AEC p95 <=3 ms, p99 <=5 ms на 10 ms block; SmartNet p95 не хуже baseline более чем на 10%; 0 underrun/late/bypass/runtime failure за 10 минут и stress.
- Reset/dispose: 100 циклов remote add/remove, track replace, mic restart, speaker switch, model reset/failure; dry path на той же временной сетке; stale echo 0 samples; полное освобождение nodes/ports/workers/tracks.
- Physical/listening: минимум два device-профиля и один внешний звонок. Если измеримого возврата нет — тест invalid, не pass.

Любой непройденный жёсткий gate означает research-only status. Пороги после просмотра результатов не ослабляются. Полный pass даёт только право на независимое повторное устройство/браузерное тестирование, не automatic rollout.

## Артефакты

- Offline: `output/aec-shadow-v1-20261129/`
- Browser: `output/aec-browser-shadow-v1-20261129/`

Оба Runner должны зафиксировать SHA модели, sidecar, corpus/inputs, candidate source и собственных скриптов до inference.
