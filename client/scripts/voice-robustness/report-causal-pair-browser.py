"""Consolidate causal timing evidence; keep overload and quiet-speech limits explicit."""
import hashlib
import json
from pathlib import Path

base = Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root = base / 'voice-click-causal-pair-browser-20261022'
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
plan = load(root / 'plan.json')
result = load(root / 'results.json')
replay = load(root / 'independent-replay/results.json')
oracle = load(base / 'voice-click-causal-pair-20261022/oracle-check.json')
baseline_root = base / 'voice-click-deadline-trace-20261022'
baseline = load(baseline_root / 'results.json')
assert plan['extraDelaySamples'] == 480 and plan['knownNegativeLookahead']
assert len(result['rows']) == len(replay['rows']) == 8
assert all(r['modelMaxDifference'] == r['vadProbabilityMaxDifference'] == 0
           and r['nnProbabilityMaxDifference'] < 1e-12 for r in replay['rows'])
assert oracle['completeOracleMaxDifference'] < 1e-12
assert not (root / 'report.md').exists()
counterfactual = []
for case in baseline['rows']:
    m = load(baseline_root / 'captures' / case['id'] / 'metadata.json')
    nn = m['stats']['fusedNnLog']
    total = earlier = vad_wait = nn_wait = both = 0
    for e in m['stats']['fusedGate']['deadlineTrace']['misses']:
        lo, hi = max(96000, e['start']), min(96000+m['scene']['samples'], e['start']+e['samples'])
        if hi <= lo:
            continue
        index = (e['nnReadyThrough'] + 752) // 480
        add = 480 if nn[index] < .1 else 0
        total += hi-lo
        earlier += max(0, min(hi, e['nnReadyThrough']+add, e['vadReadyThrough'])-lo)
        for sample in range(lo, hi):
            v, n = sample >= e['vadReadyThrough'], sample >= e['nnReadyThrough']
            both += v and n
            vad_wait += v and not n
            nn_wait += n and not v
    assert total == case['fixtureUnknownSamples'] == vad_wait+nn_wait+both
    counterfactual.append(dict(id=case['id'], oldUnknownSamples=total,
                               fixedEarlierKnownSamples=earlier,
                               remainingUnknownSamples=total-earlier,
                               waitedForNnOnly=nn_wait, waitedForVadOnly=vad_wait,
                               waitedForBoth=both))
runtime = load(root / 'runtime-manifest.json')
for r in runtime['records']:
    # The research helper is deliberately changed; application sources are not.
    if 'originalSha256' in r and '/client/src/' in Path(r['source']).as_posix():
        assert sha(Path(r['source'])) == r['originalSha256'], r['name']
assert sha(Path('client/smartnet-assets/smartnet-v54-psa.onnx')) == '37009b8639e3e1eb65d065b4b93e4053bf59485e8baed4e5afe50b4b8cdff5ce'
human = load(base / 'voice-click-recovery-traced-20261022/human-feedback.json')
assert human['speechRetained'] and human['clicksQuieter']
joint_root = base / 'voice-click-causal-pair-recovery-20261022'
joint = load(joint_root / 'recovery-replay.json')
assert joint['allCausalTracesVerified'] and len(joint['rows']) == 2
joint_rows = []
for check in joint['rows']:
    m = load(joint_root / 'captures' / check['id'] / 'metadata.json')
    failure = next(e for e in m['events'] if e['type'] == 'runtime-failure' and e['runtime'] == 'initial')
    switch = next(e for e in m['events'] if e['type'] == 'crossfade-to-filter')
    assert check['causalTrace']['audioMaxDifference'] == check['causalTrace']['modelMaxDifference'] == check['causalTrace']['gainMaxDifference'] == 0
    joint_rows.append(dict(id=check['id'], recoverySeconds=switch['end']-failure['time'],
                           attempts=m['attempts'], delayMs=49,
                           postFadeUnknownSamples=check['causalTrace']['unknownSamplesAfterFade']))
outside_unknown = 0
for row in result['rows']:
    m = load(root / 'captures' / row['id'] / 'metadata.json')
    outside_unknown += m['stats']['fusedGate']['unknownSamples'] - row['fixtureUnknownSamples']
all_passed = result['allModelHealthy'] and result['allGateDeadlinesMet'] and all(r['postFadeUnknownSamples'] == 0 for r in joint_rows)
summary = dict(status='LOCAL_CAUSAL_READINESS_PASS' if all_passed else 'LOCAL_TIMING_FAILURE_RETAINED',
               allModelHealthy=result['allModelHealthy'], allGateDeadlinesMet=result['allGateDeadlinesMet'],
               cases=[dict(id=r['id'], private=r['private'], delayMs=r['delayMs'],
                           unknownSamples=r['fixtureUnknownSamples'], fallbackSamples=r['fixtureFallbackSamples'],
                           health=r['health']) for r in result['rows']],
               oldRecordedScheduleCounterfactual=counterfactual, oracleCheck=oracle,
               combinedRecovery=joint_rows, unknownSamplesOutsideFixtures=outside_unknown,
               latestRecoveryListening=human,
               resultsSha256=sha(root / 'results.json'),
               independentReplaySha256=sha(root / 'independent-replay/results.json'),
               combinedRecoveryReplaySha256=sha(joint_root / 'recovery-replay.json'),
               scope='Fixed causal readiness with same 49ms delay and frozen envelope. '
                     'Current local replay only. Earlier CPU overruns and worst100ms quiet-speech concern remain; '
                     'no production, live capture, AEC, recapture, training or new speaker generalization proof.')
(root / 'stage-summary.json').write_text(json.dumps(summary, indent=2))
table = '\n'.join(f"| {r['id']} | {r['delayMs']:.0f} | {r['fixtureUnknownSamples']} | {r['health']['underrunSamples']} | {r['health']['bypassSamples']} |" for r in result['rows'])
joint_table = '\n'.join(f"| {r['id']} | {r['recoverySeconds']:.3f} | {r['delayMs']} | {r['postFadeUnknownSamples']} |" for r in joint_rows)
old_unknown = sum(r['oldUnknownSamples'] for r in counterfactual)
recovered = sum(r['fixedEarlierKnownSamples'] for r in counterfactual)
report = f'''# Готовность подавления без дополнительной задержки

Пользователь подтвердил для примеров восстановления: «Речь сохранилась, клики тише». Оценка сохранена вместе с хешем их манифеста. В этом шаге изменён только расчёт того, когда можно безопасно применить уже выбранное подавление.

## Причина и изменение

Диагностический повтор четырёх публичных сцен поймал {old_unknown} отсчётов с поздними решениями внутри записей. Во всех этих эпизодах ожидалась оценка основной SmartNet; отдельная VAD-модель успевала. Это не повторное доказательство причины прежнего звонка.

Огибающая защищает речь основной модели после двух соседних положительных оценок. Если последняя пришедшая оценка отрицательна, один следующий кадр ещё не может образовать такую пару. Самая ранняя возможная будущая защита начинается на 480 отсчётов позже. Прототип учитывает этот факт и безопасно получает до 10 мс запаса на доставку решения, не добавляя задержку звуку. При последней положительной оценке прежнее ожидание сохранено. Правило VAD, пороги, речевые интервалы, 5-мс переходы, 320-мс удержание и приглушение −18 дБ прежние.

Проверка на 320 комбинациях будущих оценок, 2432 префиксах и 24 077 312 уже определённых отсчётах дала максимальное отличие от зафиксированной независимой Python-огибающей {oracle['completeOracleMaxDifference']:.3g}. Это проверка причинности и пороговых границ, не оценка слухом или доказательство стабильности процессора. На сохранённом исходном расписании доставки новый расчёт мог бы вовремя определить {recovered} из {old_unknown} ранее неопределённых отсчётов. Это расчёт по тому же расписанию, не второй живой браузерный прогон. В исходном clean-p273-a18 эти пропуски были в крайне тихой паузе/нулевом хвосте: улучшение счётчика не следует выдавать за измеренный слышимый выигрыш на клике.

## Свежий браузерный прогон

Результат: **{'пройден на восьми сохранённых сценах' if all_passed else 'обнаружены непрошедшие требования, см. таблицу'}**.

| Сцена | Задержка, мс | Поздние решения внутри записи, отсчёты | Пропуски модели, отсчёты | Постоянный bypass, отсчёты |
| --- | ---: | ---: | ---: | ---: |
{table}

Для каждой сцены модель, DSP, защита тихой речи и состояния VAD независимо воспроизведены с её фактическим полным прогревом. PCM модели и вероятности VAD совпали точно. Различие sigmoid основной модели Node/Chrome ниже 1e−12. Записанный коэффициент подавления сверён с независимой прежней огибающей; дополнительные неизвестные решения при их наличии сохраняют входной звук. Пороги проверки не ослаблялись.

Семь публичных сцен и ранее разрешённая сохранённая запись Razer take-2; новой записи микрофона не было. Все сцены уже использовались в исследовании, это повторная проверка и регрессия, не новая независимая выборка. Порядок запусков и внешняя нагрузка различались, поэтому причинный выигрыш по счётчикам относится к сохранённому расписанию и математической проверке, а не к сопоставлению двух случайных нагрузок.

В служебных нулевых участках прогрева/хвоста вне самих восьми записей сохранено {outside_unknown} отсчётов с поздними решениями. Они не включены в показатель «внутри записи» и не позволяют заявлять отсутствие опозданий при неограниченной длительности или нагрузке.

## Совместно с восстановлением

В двух публичных сценах основная модель намеренно остановлена на 250 мс. В каждой после отказа прогрета новая копия с тем же оптимизированным расчётом готовности. До восстановления идёт резервный звук, поэтому подавление в этот промежуток не гарантируется.

| Сцена | Возврат фильтра после отказа, с | Задержка, мс | Поздние решения после перехода внутри записи, отсчёты |
| --- | ---: | ---: | ---: |
{joint_table}

Новые состояния модели воспроизведены от фактического кадра подключения. Записанные модельный сигнал, реальный коэффициент и итоговый звук после перехода совпали с независимым расчётом точно. Сам переход и физический capture этим сравнением не сертифицированы. Прежняя проверка ограничения двух неудачных попыток сохранена отдельно; изменение готовности не меняло код перезапуска.

## Что остаётся

Крупная перегрузка основной модели может превысить полученный запас; прежние случаи overrun/постоянного bypass сохранены и этим прогоном не отменяются. Отдельная численная проблема тихих 100-мс речевых участков также остаётся. Исходники приложения и поставляемая модель не менялись, автоматического переноса в рабочий шумодав нет. Реальный capture, восстановление browser NS, физический AEC и звонок с собеседником этим этапом не сертифицированы.
'''
(root / 'report.md').write_text(report, encoding='utf-8')
print(json.dumps(dict(status=summary['status'], baselineUnknown=old_unknown,
                     sameScheduleEarlierKnown=recovered, cases=summary['cases'], combinedRecovery=joint_rows,
                     outsideUnknownSamples=outside_unknown, report=str(root/'report.md')), indent=2))
