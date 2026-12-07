# AEC v2 CPU optimization — research-only

Дата: 2026-11-30. Это исследовательский drop-in клон, не production-интеграция.

## Границы

- `client/src`, веса моделей, исходный `shared-selected-delay-return.ts`, v2 policy files и browser harness не изменялись.
- SHA-256 исходного `shared-selected-delay-return.ts` остаётся `916159208fee12910cb73cf0d35ba63b2adfd4839b5b81c9725242d59a95b9a3`.
- Адаптивных фильтров по-прежнему три: общий legacy predictor, независимый stable predictor и guarded predictor. Четвёртый фильтр не добавлялся.
- Причинность сохранена: все решения и обучение используют только текущий и предыдущие 480-sample блоки.
- У исходного класса нет `dispose()`; проверен `reset()` и повторное использование тех же буферов. Существующий worklet lifecycle/dispose не менялся.

## Файлы

- `shared-selected-delay-return-optimized.ts` — drop-in экспорт `LinearReturnEcho` с тем же публичным API.
- `aec-kernel.ts` + `aec-kernels/aec-kernel.as.ts` — state-owned WASM kernel для partition convolution, FFT и filter update.
- `aec-evidence-kernel.ts` + `aec-kernels/aec-evidence-kernel.as.ts` — reference-only delay evidence.
- `aec-spectral-kernel.ts` + `aec-kernels/aec-spectral-kernel.as.ts` — spectral return presence.
- `aec-delay-scan-kernel.ts` + `aec-kernels/aec-delay-scan-kernel.as.ts` — coarse delay scan.
- `aec-kernels/generate-aec-kernels.mjs` — воспроизводимая генерация embedded WASM.
- `aecFft-optimized.ts` — сохранённый exact JS FFT-клон; основной optimized path использует state-owned WASM и не аллоцирует FFT scratch на блок.
- `aec-v2-optimized.test.mjs` — parity/reset/causality tests.
- `aec-v2-cpu-benchmark.mjs` — 480-sample CPU benchmark с alternated order и guard headroom estimate.

Если optimized clone подключается в другой harness, в provenance нужно включить все четыре `aec-*-kernel.ts` и их `.as.ts` источники, а не только два файла из `PRESERVED_OPTIMIZED_SOURCES` текущего v2 runner.

## Что оптимизировано

1. Одна общая 48 kHz history, frame clock и reference-only delay evidence для трёх predictor вместо трёх одинаковых копий.
2. Один coarse delay scan вместо трёх; guard validation остаётся независимой.
3. FFT/filter/input scratch живёт в WASM memory между блоками. JS копирует только 480+480 входных отсчётов и 480 выходных.
4. Partition filter update объединяет пару independent real-gradient FFT в один complex FFT (two-for-one packing). Это меняет лишь численное округление, не решение/задержку/счётчики в проверенных потоках.
5. Inverse gradient FFT объединён с truncation до 480 taps; forward gradient FFT объединён с filter accumulation.
6. Spectral presence, reference evidence и coarse scan перенесены в переиспользуемые WASM kernels; hot loop не создаёт `gains[]`, subarray views и временные FFT buffers.
7. Сохранены reset, failure fallback, silence handling и отсутствие lookahead.

## Parity

Тест: `node --experimental-transform-types --no-warnings --test scripts/voice-robustness/aec-v2-optimized.test.mjs`

- Frozen deterministic echo/double-talk/delay-change: 1600 блоков, `maxAbs <= 2e-7`.
- Recorded direct-echo corpus: 2000 блоков, тот же допуск.
- Дополнительный 10 000-block recorded replay: наблюдаемый `maxAbs = 9.313225746154785e-8`; `delaySamples`, `updates`, `selectedBlocks`, `uncertainBlocks`, `rejectedDelayMoves` совпали точно.
- Silence/quiet controls: sample-exact (`Object.is`).
- Reset, repeated frame buffers, invalid-input recovery и causal prefix: проходят.

Допуск `2e-7` — примерно `-134 dBFS`, более чем в 150 раз меньше шага 16-bit PCM (`3.0517578125e-5`). Это явный numeric tolerance из-за two-for-one FFT packing, а не заявление о побитовом равенстве после adaptation. Пороговые решения и состояние фильтра в тестах совпадают.

## CPU benchmark

Команда (из `client/`):

```powershell
node --experimental-transform-types --no-warnings scripts/voice-robustness/aec-v2-cpu-benchmark.mjs --scene direct-80ms --warmup-blocks 2000 --blocks 8000 --rounds 3 --out ../output/aec-v2-cpu-optimization-20261130/benchmark-direct.json
node --experimental-transform-types --no-warnings scripts/voice-robustness/aec-v2-cpu-benchmark.mjs --scene room-240ms --warmup-blocks 2000 --blocks 4000 --rounds 2 --out ../output/aec-v2-cpu-optimization-20261130/benchmark-room.json
node --experimental-transform-types --no-warnings scripts/voice-robustness/aec-v2-cpu-benchmark.mjs --scene changing-delay --warmup-blocks 2000 --blocks 4000 --rounds 2 --out ../output/aec-v2-cpu-optimization-20261130/benchmark-changing-delay.json
```

Среда: Windows, Node `v24.16.0`, Intel Core i9-11900KF. Медиана раундов; порядок original/optimized чередуется. Это Node CPU microbenchmark, не browser AudioWorklet deadline и не полный звонок.

| Сцена | Original p95/p99, ms | Optimized p95/p99, ms | Optimized + 0.2 ms guard estimate |
|---|---:|---:|---:|
| direct-80ms | 5.809 / 8.435 | **2.443 / 3.259** | **2.643 / 3.459** |
| room-240ms | 4.960 / 7.165 | **2.562 / 3.460** | **2.762 / 3.660** |
| changing-delay | 3.417 / 5.665 | **2.081 / 2.690** | **2.281 / 2.890** |

Candidate-only gate `p95 <= 3 ms`, `p99 <= 5 ms` проходит во всех трёх последовательных прогонах. Оценка с дополнительным residual guard `+0.1…+0.2 ms` также проходит с запасом. Guard не запускался совместно с AEC в этом измерении; это аддитивная оценка, а не combined benchmark.

Артефакты: `output/aec-v2-cpu-optimization-20261130/benchmark-*.json` и `output/aec-v2-cpu-optimization-20261130/parity.json`.

## Регенерация WASM

```powershell
$env:ASC_PATH='C:\path\to\assemblyscript\bin\asc.js'
node scripts/voice-robustness/aec-kernels/generate-aec-kernels.mjs
```

Без `ASC_PATH` скрипт использует локальный `assemblyscript`, если он установлен, иначе `npx --yes --package=assemblyscript@0.28.21 asc`. `client/package.json` не менялся.
