"""Evidence and matched listening clips for the isolated recovery prototype."""
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

base = Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root = base / 'voice-click-recovery-traced-20261022'
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
plan = load(root / 'plan.json')
replay = load(root / 'recovery-replay.json')
bounded = load(base / 'voice-click-recovery-bounded-20261022/bounded-checks.json')
assert replay['allCausalTracesVerified']
assert all(r['causalTrace']['audioMaxDifference'] == r['causalTrace']['modelMaxDifference'] ==
           r['causalTrace']['gainMaxDifference'] == 0 for r in replay['rows'])
assert len(bounded['rows']) == 1 and bounded['rows'][0]['attempts'] == 2
assert not (root / 'report.md').exists()
feedback = load(base / 'voice-click-fused-reserve-20261022/human-feedback.json')
assert feedback['retainedBoth']
reserve = load(base / 'voice-click-fused-reserve-20261022/stage-summary.json')
failures = {}
for name in ['voice-click-browser-reserve-voices-20261022', 'voice-click-browser-threads2-20261022']:
    result = load(base / name / 'results.json')
    assert not result['allModelHealthy'] and not result['allGateDeadlinesMet']
    failures[name] = dict(allModelHealthy=False, allGateDeadlinesMet=False,
                         cases=[dict(id=r['id'], health=r['health'],
                                     unknownSamples=r['fixtureUnknownSamples']) for r in result['rows']])
runtime = load(root / 'runtime-manifest.json')
for record in runtime['records']:
    if 'originalSha256' in record:
        assert sha(Path(record['source'])) == record['originalSha256'], record['name']
shipping = Path('client/smartnet-assets/smartnet-v54-psa.onnx')
assert sha(shipping) == '37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
assert sha(Path(plan['smartnetModel'])) == plan['smartnetSha256']
assert sha(Path(plan['vadModel'])) == plan['vadSha256']
rows, signals, hashes = [], {}, {}

def read(path):
    x, sr = sf.read(path, dtype='float64')
    assert sr == 48000 and x.ndim == 1 and np.isfinite(x).all()
    return x

for scene in plan['cases']:
    folder = root / 'captures' / scene['id']
    m = load(folder / 'metadata.json')
    failure = next(e for e in m['events'] if e['type'] == 'runtime-failure' and e['runtime'] == 'initial')
    switch = next(e for e in m['events'] if e['type'] == 'crossfade-to-filter')
    check = next(r for r in replay['rows'] if r['id'] == scene['id'])
    active = next(r for r in m['runtimes'] if r['id'] == m['activeRuntime'])
    assert active['stats']['underrunSamples'] == active['stats']['bypassSamples'] == 0
    start = m['sourceStartFrame'] - m['captureStartFrame'] + 2352
    signals[scene['id']] = {name: read(folder / (name + '.wav'))[start:start+scene['samples']]
                            for name in ['initial-route', 'recovered']}
    signals[scene['id']]['target'] = read(Path(scene['target']))
    hashes[scene['id']] = {name: sha(folder / (name + '.wav')) for name in ['initial-route', 'recovered']}
    unknown = check['causalTrace']['unknownSamplesAfterFade']
    rows.append(dict(id=scene['id'], attempts=m['attempts'], delayMs=49,
                     faultToFilterSeconds=switch['end']-failure['time'],
                     replacementUnderrunSamples=0, replacementBypassSamples=0,
                     postFadeComparedSamples=check['comparedSamples'],
                     postFadeUnknownSamples=unknown, postFadeUnknownTotalMs=unknown/48,
                     postFadeCausalAudioMaxDifference=0,
                     metadataSha256=sha(folder / 'metadata.json')))

out = root / 'listening'
out.mkdir()
examples = []
for ident, name, lo, hi, stages in [
    ('clean-p275-a18', 'quiet-speech-recovery--ABC', 3, 7, ['initial-route', 'recovered', 'target']),
    ('p275-mouse2-a18', 'late-clicks-after-recovery--AB', 7.2, 9, ['initial-route', 'recovered']),
]:
    chunks = [signals[ident][s][round(lo*48000):round(hi*48000)] for s in stages]
    gain = 16
    assert max(np.max(abs(x)) for x in chunks) * gain < 1
    parts, timeline, clock = [], [], 0
    for stage, x in zip(stages, chunks):
        if parts:
            parts.append(np.zeros(28800))
            clock += .6
        y = x.copy() * gain
        y[:240] *= np.linspace(0, 1, 240)
        y[-240:] *= np.linspace(1, 0, 240)
        timeline.append(dict(stage=stage, start=clock, end=clock+hi-lo))
        clock += hi-lo
        parts.append(y)
    wav = out / (name + '.wav')
    y = np.concatenate(parts)
    sf.write(wav, y, 48000, subtype='PCM_24')
    assert np.max(abs(read(wav)-y)) < 2**-23
    examples.append(dict(path=str(wav), sha256=sha(wav), scene=ident,
                         sourceInterval=[lo, hi], commonGain=gain,
                         commonGainDb=float(20*np.log10(gain)), endpointFadeSamples=240,
                         sequence=timeline))

manifest = dict(examples=examples, sourceHashes=hashes,
                scope='A: initial filter route left in raw bypass after the explicit fault. '
                      'B: actual browser waveform with bounded recovery. C: original clean reference. '
                      'Same source-clock 49ms alignment, common gain16, no separate normalization. '
                      'Diagnostic taps before comfort/leveler, not full call output. '
                      'Public saved scenes only. Not a normal healthy-old-vs-new denoise A/B.')
(out / 'manifest.json').write_text(json.dumps(manifest, indent=2))
summary = dict(status='RESEARCH_RECOVERY_VERIFIED_WITH_GATE_DEADLINE_GAP', rows=rows,
               failedRuntimeTrials=failures, boundedRecovery=bounded,
               latestNamedSpeechExamplesAccepted=feedback,
               reserveWorst100msNumericGateStillFailed=not reserve['retainedNumericGates']['quietCleanWorst100ms'],
               applicationSourceAndShippingModelUnchanged=True,
               sourceClockTraceReplaySha256=sha(root / 'recovery-replay.json'),
               listeningManifestSha256=sha(out / 'manifest.json'),
               scriptSha256=sha(Path(__file__)),
               boundary='Isolated graph prototype, no mic, capture NS constraints, WebRTC, production deployment or AEC proof.')
(root / 'stage-summary.json').write_text(json.dumps(summary, indent=2))
table = '\n'.join(f"| {r['id']} | {r['faultToFilterSeconds']:.3f} с | 49 мс | {r['postFadeUnknownTotalMs']:.1f} мс суммарно | 0 |" for r in rows)
report = f'''# Восстановление шумодава: изолированный браузерный прототип

Последняя оценка пользователя «Речь сохранилась в обоих» записана для двух резервных речевых A/B/C. Это подтверждение этих фрагментов. Численная проблема отдельных тихих 100-мс участков сохранена, выпуск не разрешён автоматически.

## Что обнаружено после проверки новых голосов

На первом браузерном прогоне четырёх новых сцен один запуск основной модели не уложился в реальное время: 31 264 отсчёта резервного звука вместо результата модели. Ещё в двух сценах опаздывали решения дополнительного подавления. Удвоение числа потоков WASM не решило проблему: другой запуск перешёл в постоянный bypass. Оба отрицательных результата сохранены в соседних папках, их нельзя считать пройденными проверками.

Это локальные сохранённые сцены, а не трассировка прежнего разговора с другом. Причина исходного звонка не установлена. В текущем коде приложения SmartNet после отказа может оставаться отключённым до смены режима/звонка; обработчик восстанавливает browser NS через applyConstraints. Этот реальный capture-механизм здесь не вызывался.

## Что сделано в прототипе

При явной 250-мс остановке Worker старый маршрут продолжает отдавать звук. Новая копия фильтра подключается к тому же источнику, прогревается 500 мс без выдачи в активный выход, проверяется на ошибки и совпадение задержки. Затем выполняется 3-мс переход. Не более двух попыток с паузой 350 мс. Веса, пороги речи и задержка 49 мс прежние.

| Сцена | От отказа до завершения перехода | Задержка | Поздние решения после перехода | Ошибка независимого расчёта звука |
| --- | ---: | ---: | ---: | ---: |
{table}

После перехода основная модель в обоих запусках не пропустила ни одного отсчёта. Её новые состояния воспроизведены независимо от реального первого входного кадра. Записанные модельный сигнал, коэффициент и итоговый звук совпали с расчётом точно, без подбора сдвига по эталону. Проверка точного совпадения начинается спустя 256 отсчётов после завершения перехода и не сертифицирует слышимость самого перехода.

Остаётся проблема сроков: в clean-p275-a18 после перехода 2208 отсчётов, суммарно 46 мс, прошли без дополнительного приглушения из-за опоздавших решений. Это не один обязательно непрерывный провал. Основная модель продолжала работать. Защита в этой ситуации сохраняет её звук, поэтому речь не обрезается дополнительным подавлением, но шум может проскакивать. Считать этот прогон прошедшим все требования к срокам нельзя.

В отдельном отрицательном тесте намеренно сломаны обе новые копии. Две попытки отклонены, переходов нет, третья попытка не запущена. На 349296 отсчётах после исходного отказа выход в точности совпал с независимой задержанной копией исходного звука; заглушения вместо резервного маршрута нет.

## Примеры

В listening/ A — старый маршрут, оставшийся в резервном пропуске после намеренного отказа; B — записанный выход с восстановлением; C — исходная чистая речь. Общий коэффициент усиления 16 (+24,08 дБ), без отдельной нормализации. Это диагностические выходы до фонового комфорта и выравнивателя громкости, не обычное сравнение двух здоровых версий и не полный выход звонка.

- quiet-speech-recovery--ABC.wav: тихая речь в момент возврата фильтрации, источник 3–7 с.
- late-clicks-after-recovery--AB.wav: поздняя пауза с кликами после восстановления, источник 7,2–9 с.

## Граница результата

Изменены только исследовательские скрипты и изолированные снимки. Исходники приложения и поставляемая модель проверены по хешам, не менялись. Нового микрофонного захвата, обучения на личной записи, публикации или проверки AEC нет. Двух успешных запусков недостаточно для оценки частоты отказов под произвольной нагрузкой. Следующий необходимый шаг — обеспечить своевременные решения защиты и проверить жизненный цикл восстановления вместе с browser NS и реальным capture-трактом, прежде чем переносить прототип в рабочий режим.
'''
(root / 'report.md').write_text(report, encoding='utf-8')
print(json.dumps(dict(rows=rows, examples=examples, report=str(root/'report.md')), ensure_ascii=False, indent=2))
