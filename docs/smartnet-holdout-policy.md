# SmartNet final holdout policy — 29.11.2026

## Статус старых «резервов»

`p268/p269/p270` больше не считаются свежим holdout. Они были исключены из quiet fine-tune `clicks-v1`, но позже открыты для exploratory validation и попали в обучающий пул ERB-экспериментов. По sampler-state подтверждено использование всех 13 речевых файлов из `voice-quiet-click-validation-20261021`.

Четыре старых excluded mouse-источника также не подходят:

- `freesound_125377` — одинаковые байты в train/test и в DNS `pack-0001`;
- `bigsoundbank_1740` — та же MacBook-trackpad семья, что train 1738/1739/1741;
- `esc50_5-237315` — полный Freesound source с тем же ID есть в train;
- `freesound_137397` — многократное evaluation, включая ERB heldout.

## Кандидаты final-only резерва

`p295/p300/p302` также не приняты: аудит нашёл 156 исторических speaker references в старых Playwright training manifests. Расширенная проверка 164 manifests/inventories охватила всех 109 локальных VCTK-дикторов; у каждого есть хотя бы одна реальная source/eval/training reference. Приемлемый final-only speaker set с нулём ссылок сейчас **не верифицирован**.

Mouse-источники сохраняют предварительный статус source-disjoint в проверенной области:

- `freesound_154759_48k_mono.wav`;
- `freesound_208204_48k_mono.wav`;
- `freesound_210383_48k_mono.wav`;
- `freesound_213004_48k_mono.wav`.

Любой окончательный резерв **не является rig-disjoint**: нет `rig_id`, `deviceGroup`, микрофона, комнаты и расстояния. VCTK — английское чтение, не русскоязычная когорта и не естественный шёпот.

## Текущий статус

29.11.2026 final-only аудио ещё не генерировался и inference не запускался. Оба development veto получили NO-GO: v1 — 0 click-burst recall, 5.56% no-click false veto и 60 мс noncausal lookahead; v2 — 40% hint-only false veto, 0 click-burst кандидатов и нулевой click/pause выигрыш. Поэтому резерв не открывали для подбора порогов. Дополнительный speaker-аудит завершился NO-GO: приемлемого final-only VCTK speaker set нет; plan-only артефакт сохранён, но WAV/corpus/inference не создавались.

## Правила

1. До генерации заморозить exact file list, SHA-256, seed, scene matrix, пороги veto и SHA скриптов.
2. Проверить отсутствие по content SHA, speaker, canonical family и recording aliases.
3. После первого открытия final результатов не подбирать пороги, модель или checkpoint на этом наборе.
4. Любой положительный результат всё равно требует физического A/B, русского голоса и rig-метаданных.
5. Для будущих экспериментов завести единый exposure ledger; изменение списка reserved speakers требует явного решения владельца.
