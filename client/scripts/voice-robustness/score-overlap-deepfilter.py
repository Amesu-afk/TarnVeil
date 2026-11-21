"""Score the fixed public DFN/current-SmartNet comparison, including failures."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

parser = argparse.ArgumentParser()
parser.add_argument('lab', type=Path)
parser.add_argument('output', type=Path)
args = parser.parse_args()
root, lab = args.output, args.lab
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
run = load(root / 'run.json')
plan = load(root / 'plan-before-evaluation.json')
manifest_path = lab / 'voice-production-ab-20261023/cases.json'
assert run['complete'] and sha(manifest_path) == run['manifestSha256']
scenes = load(manifest_path)['cases']
assert {r['id'] for r in run['rows']} == {s['id'] for s in scenes}
records = {r['id']: r for r in run['rows']}

def read(path, expected=None):
    path = Path(path)
    if expected:
        assert sha(path) == expected, path
    x, sr = sf.read(path, dtype='float64')
    assert sr == 48000 and x.shape == (480000,) and np.isfinite(x).all()
    return x

def rms(x):
    return float(np.sqrt(np.mean(x * x)))

def db(x):
    return float(20 * np.log10(max(float(x), 1e-20)))

def gain(old, new):
    return db(old) - db(new)

def dist(values):
    a = np.array(values)
    return dict(count=len(a), median=float(np.median(a)), p10=float(np.percentile(a, 10)),
                minimum=float(a.min()), maximum=float(a.max()),
                winsOverPoint2Db=int(np.sum(a > .2)), regressionsOverPoint2Db=int(np.sum(a < -.2)))

signals, rows, events, clean_windows = {}, [], [], []
for scene in scenes:
    ident = scene['id']
    record = records[ident]
    raw = read(scene['input'], record['inputSha256'])
    old = read(record['baselineFile'], record['baselineSha256'])
    new = read(root / (ident + '.wav'), record['sha256'])
    target = read(scene['target'])
    assert np.max(abs(new)) < 1
    signals[ident] = dict(raw=raw, smartnet=old, deepfilter=new, target=target)
    section = slice(144000, 336000)
    projection = lambda wave, sl: db(abs(np.dot(wave[sl], target[sl])) / max(float(np.dot(target[sl], target[sl])), 1e-30))
    row = dict(id=ident, kind=scene['kind'], attenuationDb=scene['attenuationDb'],
               wholeSpeechErrorRmsGainDb=gain(rms((old-target)[section]), rms((new-target)[section])),
               targetProjectionChangeDb=projection(new, section)-projection(old, section),
               outputPeak=float(abs(new).max()))
    windows = []
    for at in range(144000, 336000, 4800):
        sl = slice(at, at+4800)
        if rms(target[sl]) <= 10 ** (-90 / 20):
            continue
        w = dict(id=ident, attenuationDb=scene['attenuationDb'], startSeconds=at/48000,
                 fullErrorRmsGainDb=gain(rms((old-target)[sl]), rms((new-target)[sl])),
                 targetProjectionChangeDb=projection(new, sl)-projection(old, sl))
        windows.append(w)
        if scene['kind'] == 'control':
            clean_windows.append(w)
    row['worst100msErrorRmsGainDb'] = min(w['fullErrorRmsGainDb'] for w in windows)
    row['worst100msProjectionChangeDb'] = min(w['targetProjectionChangeDb'] for w in windows)
    if scene['kind'] == 'mixture':
        scene_events = []
        for event in scene['events']:
            lo, hi = event-480, event+5760
            if not 3.2*48000 < lo < hi < 6.8*48000:
                continue
            sl = slice(lo, hi)
            if rms(target[sl]) <= 10 ** ((-42-scene['attenuationDb']) / 20):
                continue
            e = dict(id=ident, attenuationDb=scene['attenuationDb'], eventSample=event,
                     fullErrorRmsGainDb=gain(rms((old-target)[sl]), rms((new-target)[sl])),
                     fullErrorPeakGainDb=gain(float(abs((old-target)[sl]).max()), float(abs((new-target)[sl]).max())))
            events.append(e)
            scene_events.append(e)
        row['overlapEventCount'] = len(scene_events)
        row['medianOverlapFullErrorRmsGainDb'] = float(np.median([e['fullErrorRmsGainDb'] for e in scene_events])) if scene_events else None
    rows.append(row)

summary = {}
for level in [0, 18]:
    clean = [r for r in rows if r['kind'] == 'control' and r['attenuationDb'] == level]
    mix = [r for r in rows if r['kind'] == 'mixture' and r['attenuationDb'] == level]
    ev = [e for e in events if e['attenuationDb'] == level]
    cw = [w for w in clean_windows if w['attenuationDb'] == level]
    summary[str(level)] = dict(
        overlapFullErrorRmsGainDb=dist([e['fullErrorRmsGainDb'] for e in ev]),
        overlapFullErrorPeakGainDb=dist([e['fullErrorPeakGainDb'] for e in ev]),
        sceneMedianOverlapFullErrorRmsGainDb=dist([r['medianOverlapFullErrorRmsGainDb'] for r in mix if r['medianOverlapFullErrorRmsGainDb'] is not None]),
        mixtureWholeSpeechErrorGainDb=dist([r['wholeSpeechErrorRmsGainDb'] for r in mix]),
        cleanWholeSpeechErrorGainDb=dist([r['wholeSpeechErrorRmsGainDb'] for r in clean]),
        cleanActive100msErrorGainDb=dist([w['fullErrorRmsGainDb'] for w in cw]),
        cleanWholeTargetProjectionChangeDb=dist([r['targetProjectionChangeDb'] for r in clean]),
    )
gates = dict(
    overlapMedian=all(summary[str(l)]['overlapFullErrorRmsGainDb']['median'] >= 1 for l in [0, 18]),
    overlapLowerDecile=all(summary[str(l)]['overlapFullErrorRmsGainDb']['p10'] >= -.2 for l in [0, 18]),
    cleanWhole=all(r['wholeSpeechErrorRmsGainDb'] >= -.2 for r in rows if r['kind'] == 'control'),
    clean100ms=all(w['fullErrorRmsGainDb'] >= -1 for w in clean_windows),
    quietWholeMixture=all(r['wholeSpeechErrorRmsGainDb'] >= -.2 for r in rows if r['kind'] == 'mixture' and r['attenuationDb'] == 18),
)

# Predeclared representative/worst selection. Four-second context, one gain for
# all tracks derived from the clean target; never normalize the denoisers apart.
example_dir = root / 'listening'
example_dir.mkdir(exist_ok=True)
selected = []
for level in [0, 18]:
    candidates = sorted((r for r in rows if r['kind'] == 'mixture' and r['attenuationDb'] == level and r['medianOverlapFullErrorRmsGainDb'] is not None), key=lambda r: r['medianOverlapFullErrorRmsGainDb'])
    selected.append(('median-normal' if level == 0 else 'median-quiet', candidates[len(candidates)//2]['id']))
worst = min((r for r in rows if r['kind'] == 'mixture' and r['attenuationDb'] == 18), key=lambda r: r['wholeSpeechErrorRmsGainDb'])
selected.append(('worst-quiet-mixture', worst['id']))
worst_clean = min(clean_windows, key=lambda w: w['fullErrorRmsGainDb'])
selected.append(('worst-clean-window', worst_clean['id']))
examples = []
for name, ident in selected:
    x = signals[ident]
    sl = slice(144000, 336000)
    shared_gain = min(.06 / max(rms(x['target'][sl]), 1e-8), .95 / max(float(abs(v[sl]).max()) for v in x.values()))
    files = {}
    for key, value in x.items():
        path = example_dir / (name + '-' + key + '.wav')
        sf.write(path, (value[sl] * shared_gain).astype('float32'), 48000, subtype='FLOAT')
        files[key] = dict(path=str(path), sha256=sha(path))
    examples.append(dict(name=name, id=ident, startSeconds=3, seconds=4, sharedGain=shared_gain, files=files))

result = dict(summary=summary, gates=gates, allGatesPassed=all(gates.values()), rows=rows, events=events,
              clean100msWindows=clean_windows, examples=examples, planSha256=sha(root/'plan-before-evaluation.json'),
              runSha256=sha(root/'run.json'), scoreSourceSha256=sha(Path(__file__)),
              acceptedImprovement=False, productChanged=False,
              boundary=plan['boundary']+' Full errors combine residual noise and speech damage; paired effect or true isolated click attenuation is not claimed. No listening judgment was automated.')
(root/'results.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
lines = ['# Посторонние звуки поверх речи: DeepFilterNet3 против текущего SmartNet', '',
         '24 октября 2026. Сравнение на 68 ранее использованных публичных сценах: 52 наложения, 16 чистых контролей. Это development, не новый независимый тест.', '',
         'База: принятый smartnet-v54-clicks-v1 (repair1600), protect12-bounded-v1 и замороженное подавление пауз. Альтернатива: уже поставляемый DFN3 при 95 дБ, отдельно от SmartNet, без дополнительного подавителя щелчков. До выравнивания громкости, комфортного шума, AEC и кодека.', '',
         '| Уровень | Изменение полной RMS-ошибки на кликах, медиана | Нижний дециль | Изменение полной ошибки на чистой речи, худшее |',
         '| --- | ---: | ---: | ---: |']
for level, label in [(0, 'Обычная речь'), (18, 'Тихая речь (ослабленная запись)')]:
    s = summary[str(level)]
    lines.append(f"| {label} | {s['overlapFullErrorRmsGainDb']['median']:.2f} дБ | {s['overlapFullErrorRmsGainDb']['p10']:.2f} дБ | {s['cleanWholeSpeechErrorGainDb']['minimum']:.2f} дБ |")
lines += ['', 'Плюс означает меньшую ошибку относительно чистой дорожки. Это не дБ изолированного подавления клика и не изменение слышимой громкости голоса.', '',
          '## Контроль сравнения', '',
          f"Фиксированная задержка включённого DFN3: {plan['calibration']['delay']} отсчётов ({plan['calibration']['delay']/48:.3f} мс); из них 1440 внутри модели и 896 в очереди Worklet. Измерена на отдельном широкополосном сигнале с известным floor при 1/2 дБ; задержка не подбиралась по оцениваемым голосам. При 0 дБ сам DFN обходит внутреннюю обработку, поэтому измерение только bypass дало бы неверное выравнивание.", '',
          f"95-дБ прямой WASM и фактическая patched-Worklet реализация совпали: max difference {plan['directWorkletMaximumDifference']:.3g}. Нулевой вход точен; весь хвост файла сохранён; хеши всех источников и базовых выходов проверены. Проверяется цифровая обработка, не задержка живого звонка.", '',
          '## Пороговые проверки', '']
for key, passed in gates.items():
    lines.append(f"- {key}: {'пройдено' if passed else 'не пройдено'}")
lines += ['', '## Примеры', '', 'Сохранены медианная обычная и тихая сцены, худшая тихая смесь и худший чистый 100-мс фрагмент с контекстом 3–7 с. В каждой группе raw/SmartNet/DFN/reference используют одно усиление. Прослушивание человеком ещё не оценено.', '',
          '## Решение', '',
          'Подключать DFN3 автоматически вместо нынешнего режима по этому сравнению нельзя. Нужна проверка всех сохранённых регрессий и слушательская оценка. Следующая обучаемая задача — отделение физической шумовой дорожки на входе, с чистой речью и нулём как отдельными обязательными контролями; постфильтр, угадывающий разность двух обработанных выходов, в предыдущих опытах полезную общую коррекцию не выучил.', '',
          'Для фоновой чужой речи потребуется отдельная постановка выбора целевого говорящего. Эта проверка относится к механическим звукам мыши и не доказывает удаление чужого голоса, шёпота, клавиатуры или всех бытовых шумов.', '',
          'Приложение, модель и прод не менялись. Новая запись микрофона и персональное обучение не выполнялись. Первый прерванный каталог voice-overlap-deepfilter-20261024 использовал неверную bypass-задержку и полностью исключён из результатов; действителен только v2.']
(root/'report.md').write_text('\n'.join(lines)+'\n', encoding='utf-8')
print(json.dumps(dict(summary=summary, gates=gates, allGatesPassed=all(gates.values()), examples=[dict(name=e['name'], id=e['id']) for e in examples]), indent=2))
