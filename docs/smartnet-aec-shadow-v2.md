# SmartNet AEC shadow v2 — 30.11.2026

Статус: research only. Production-тракт и веса не изменяются.

V1 завершился NO-GO в offline и browser. V2 разделяет работу на три независимых потока:

1. **CPU:** оптимизированный drop-in кандидат без изменения samples/поведения; целевые p95 <=3 ms, p99 <=5 ms на 10 ms block.
2. **Clock/VAD/lifecycle:** отдельный browser harness с AudioContext clock, отслеживанием decoded reference lag, детерминированным VAD для A/B parity и 100 reset/dispose cycles.
3. **Adaptation policy:** cold-start lock для первичного acquisition и echo-gated восстановление речи после SmartNet на выровненных 304 samples; общий predictor/selector и presence/release-пороги не меняются. Не подбирается на final holdout.

## Архитектура policy v2

- Cold acquisition разрешён не ранее 3 секунд только при `delaySamples === null`: correlation >=.90/accepted>=1 или >=.85/accepted>=2. Обычный supported остаётся .72/accepted>=4.
- Cold-lock замораживает delay/trust/filter updates, снимается после 20 последовательных хороших блоков; аварийный предел 1000 блоков.
- Candidate delay move разрешён только при correlation >=.90; baseline/shared ветка остаётся прежней.
- AEC выдаёт sidechain: обработанный сигнал, raw mic и reference с одинаковой задержкой 480 samples.
- После SmartNet выполняется blend `output += .9 * weight * (delayedAec - output)` только при подтверждённом возврате, независимой речи и прохождении impulse/pitch/coherence/persistence guard.
- `delayedAec` выровнен exactly на 304 samples; weight=0 не меняет ни одного бита; eligible all-zero AEC блок обнуляет output, исключая digital-zero ratio-артефакты.

## Неизменные gates

- No-echo normal/quiet/silence: побитово точные AEC и SmartNet A/B после фиксированной компенсации 480 samples.
- Near-speech: 0 регрессий полной ошибки >0.2 dB в 100 ms и whole phrase; projected voice gain >= −1 dB.
- Double-talk: каждая direct-сцена >=15 dB, каждая room >=10 dB; projected gain >= −1 dB.
- Echo-only: direct ERLE >=15 dB, room >=10 dB в каждой паузе.
- Disappearance: lag <=0.5 s, post ERLE >=20 dB, без роста RMS/peak >0.2 dB.
- Noise-only: рост RMS/peak <=0.2 dB во всех окнах.
- Latency: ровно 480 samples / 10 ms; candidate budget 2832 samples / 59 ms до кодека.
- Clock: drift <=1 sample за 10 минут; decoded reference lag drift <=1 sample.
- CPU: AEC p95 <=3 ms, p99 <=5 ms; SmartNet p95 не хуже baseline более чем на 10%.
- Runtime: 0 underrun/late/bypass/runtime failure за 10 минут и stress.
- Lifecycle: 100 циклов remote add/remove, track replace, mic restart, speaker switch, model reset/failure; stale echo 0 samples; полное освобождение ресурсов.
- Physical/listening: два device-профиля и внешний звонок; отсутствие измеримого возврата — invalid.

Любой failed/unverified hard gate означает NO-GO. Пороги после просмотра результатов не ослабляются.

## Артефакты

- CPU candidate: `client/scripts/voice-robustness/*optimized*`
- Browser v2: `client/scripts/voice-robustness/aec-browser-shadow-v2/`
- Output: `output/aec-browser-shadow-v2-20261130/`
- Offline v2: отдельный каталог, не перезаписывающий `output/aec-shadow-v1-20261130-resume-4/`

## Обязательные ablations

- V2 без residual restoration: browser direct должен снова упереться примерно в 11,5 dB.
- V2 без cold-lock: холодные p252/p254 должны снова провалиться.
- V2 без delay-correlation guard: комнатные cold/transition regressions должны вернуться.
- `alpha = 0 / .5 / .9 / 1`: .9 выбран заранее, не подбирается после просмотра.
- Отдельный импульсный тест подтверждает 304-sample alignment.

## Текущий статус

Policy v2 реализована в research-only файлах `shared-selected-delay-return-v2.ts`, `aec-shadow-adapter-v2.ts`, `echo-restoration-v2.ts` и `aec-shadow-current-smartnet-v2.ts`. 18 policy-тестов и research-typecheck проходят; no-echo identity и 304/544-sample alignment подтверждены. Добавлена телеметрия `removedPower`; browser harness заморожен с candidate SHA `c069fb932afea3ee16ea64a349d18981905969a638e5717f06227dc3a4462f69`, 18 сценами и 100 lifecycle cycles. Общий research-прогон: 72/72. До CPU-оптимизации exploratory benchmark даёт p95 6.001 ms и p99 8.974 ms, поэтому acceptance НЕ заявлен. Отдельный optimized clone исходного v1-пути даёт p95 2.44–2.56 ms и p99 3.26–3.46 ms при parity <=2e-7; перенос этих kernels в policy v2 с cold-lock выполняется отдельно и пока не является acceptance.

V1 остаётся замороженным отрицательным результатом и не используется для выбора порогов V2.
