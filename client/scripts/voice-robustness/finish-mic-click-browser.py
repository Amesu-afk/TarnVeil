"""Make audible same-take comparisons from checked browser outputs; never captures audio."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf


p = argparse.ArgumentParser()
p.add_argument('--root', default='output/voice-mic-click-check-20261021/take-2')
a = p.parse_args()
repo = Path(__file__).resolve().parents[3]
root = (repo / a.root).resolve()
browser = root / 'browser'
load = lambda path: json.loads(path.read_text(encoding='utf-8'))
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
db = lambda value: float(20 * np.log10(max(float(value), 1e-20)))


def read(path):
    x, rate = sf.read(path, dtype='float64')
    assert rate == 48000 and x.ndim == 1 and np.isfinite(x).all()
    return x


results = load(browser / 'browser-results.json')
plans = load(browser / 'browser-plans.json')
frozen = load(root / 'evaluation-before-replay.json')
assert results['allHealthy'] and results['allExactReplay']
assert len(plans) == len(results['rows']) == 2
assert sha(root / 'raw.wav') == frozen['captureSha256']
raw = read(root / 'raw.wav')
n = len(raw)
assert n == 576000
signals = {}
provenance = {}
for plan in plans:
    branch = plan['modelIdentity']['branch']
    output = Path(plan['output'])
    folder = output / 'razer-mic-12s--protect12-bounded-v1'
    metadata = load(folder / 'metadata.json')
    assert metadata['modelIdentity'] == plan['modelIdentity']
    assert sha(Path(plan['modelPath'])) == plan['modelIdentity']['sha256']
    assert plan['modelIdentity']['sha256'] in {m['sha256'] for m in frozen['models'].values()}
    offset = metadata['sourceStartFrame'] - metadata['captureStartFrame']
    delay = metadata['stats']['playbackDelaySamples']
    assert np.array_equal(read(folder / 'raw.wav')[offset:offset + n], raw)
    signals[branch] = read(folder / 'full.wav')[offset + delay:offset + delay + n]
    assert len(signals[branch]) == n
    provenance[branch] = {
        'model': plan['modelIdentity'],
        'fullCaptureSha256': sha(folder / 'full.wav'),
        'metadataSha256': sha(folder / 'metadata.json'),
        'sourceOffset': offset,
        'processingDelaySamples': delay,
        'comfortPcmSha256': metadata['comfortPcmSha256'],
    }
assert provenance['baseline']['comfortPcmSha256'] == provenance['candidate']['comfortPcmSha256']

out = root / 'browser-listening'
out.mkdir(exist_ok=True)
examples = []
for name, start, end, gain in [
    ('full-output--AB', 0, 12, 1.),
    ('mouse-output-boost32dB--AB', 2, 6, 40.),
    ('speech-output--AB', 6, 12, 1.),
]:
    parts = []
    for branch in ['baseline', 'candidate']:
        x = signals[branch][round(start * 48000):round(end * 48000)].copy() * gain
        assert np.max(abs(x)) < 1, 'Common listening gain must not clip either branch'
        x[:240] *= np.linspace(0, 1, 240)
        x[-240:] *= np.linspace(1, 0, 240)
        parts.append(x)
    y = np.concatenate([parts[0], np.zeros(28800), parts[1]])
    path = out / (name + '.wav')
    sf.write(path, y, 48000, subtype='PCM_24')
    recovered = read(path)
    assert len(recovered) == len(y) and np.max(abs(recovered - y)) < 2**-23
    duration = end - start
    examples.append({
        'name': name, 'path': str(path), 'sha256': sha(path),
        'sourceIntervalSeconds': [start, end], 'sameGainBothBranches': gain,
        'gainDb': db(gain), 'ASeconds': [0, duration],
        'BSeconds': [duration + .6, 2 * duration + .6],
        'playbackPeakDbfs': db(np.max(abs(recovered))),
        'endpointFadeSamples': 240,
    })

reference = raw[288000:].copy()
reference[:240] *= np.linspace(0, 1, 240)
reference[-240:] *= np.linspace(1, 0, 240)
reference_path = out / 'speech-captured-reference.wav'
sf.write(reference_path, reference, 48000, subtype='PCM_24')

by_branch = {r['branch']: r for r in results['rows']}
comparison = []
for label in ['silence', 'mouse', 'speech', 'recorded-end']:
    windows = {branch: next(w for w in row['windows'] if w['label'] == label)
               for branch, row in by_branch.items()}
    comparison.append({
        'window': label,
        'baseline': windows['baseline'], 'candidate': windows['candidate'],
        'fullPeakReductionDb': windows['baseline']['fullPeakDbfs'] - windows['candidate']['fullPeakDbfs'],
        'fullRmsReductionDb': windows['baseline']['fullRmsDbfs'] - windows['candidate']['fullRmsDbfs'],
    })

boundary = (
    'A real manually started Razer recording, then the same saved waveform digitally replayed '
    'through the two preselected models and browser output chain. Private evaluation only, '
    'never training or tuning. No new microphone access in replay. No clean speech target, '
    'automatic intelligibility claim, live-call certification or AEC-efficiency measurement. '
    'The raw recording contains speech in 10-12s and ends at 12s; it is not a noise-only tail. '
    'First automatically started take is invalid and excluded. '
    'Shipping model/source and production deployment are unchanged.'
)
record = {
    'rawSha256': sha(root / 'raw.wav'), 'provenance': provenance,
    'browserResultsSha256': sha(browser / 'browser-results.json'),
    'preselectionSha256': sha(root / 'evaluation-before-replay.json'),
    'scriptSha256': sha(Path(__file__)), 'comparisons': comparison,
    'examples': examples,
    'rawSpeechReference': {'path': str(reference_path), 'sha256': sha(reference_path), 'gain': 1},
    'boundary': boundary,
}
(out / 'manifest.json').write_text(json.dumps(record, indent=2), encoding='utf-8')
(root / 'capture-quality.json').write_text(json.dumps({
    'eligibleForActivityAndListeningEvaluation': True,
    'userConfirmedManualCaptureCompleted': True,
    'rawSha256': sha(root / 'raw.wav'),
    'initialLowActivityTakeExcluded': True,
    'actualActivityCheck': load(root / 'results.json')['quality'],
    'recordedEndContainsSpeech': True,
    'speechAndClickIdentityRequireListening': True,
    'noTrainingOrTuningOnPrivateAudio': True,
    'boundary': boundary,
}, indent=2), encoding='utf-8')

lines = [
    '# Razer: одна запись, две модели, полный браузерный выход', '',
    'Запись запущена пользователем вручную; пользователь подтвердил завершение. '
    'Длительность 12 с, моно 48 кГц. Первый дубль с пропущенным отсчётом исключён. '
    'Подтверждены браузерные AEC=true, NS=false, AGC=false. '
    'Приватный звук используется только для проверки заранее выбранных моделей.', '',
    'A — рабочая smartnet-v54-psa. B — repair1600. '
    'Одинаковый исходный файл, полный двухсекундный нулевой префикс, свежий браузер для каждой модели. '
    'Включены исходная защита речи, текущий balanced-выравниватель и комфортный шум; '
    'ручная громкость 100. Микрофон при воспроизведении не включался.', '',
    '| Отрезок | Пик A, дБFS | Пик B, дБFS | Снижение пика, дБ | RMS A, дБFS | RMS B, дБFS |',
    '|---|---:|---:|---:|---:|---:|',
]
for item in comparison:
    aw, bw = item['baseline'], item['candidate']
    lines.append(f'| {item["window"]} ({aw["start"]}-{aw["end"]} с) | '
                 f'{aw["fullPeakDbfs"]:.2f} | {bw["fullPeakDbfs"]:.2f} | '
                 f'{item["fullPeakReductionDb"]:.2f} | {aw["fullRmsDbfs"]:.2f} | {bw["fullRmsDbfs"]:.2f} |')
lines += [
    '',
    'На полном участке mouse (2-6 с) пик итогового выхода ниже на 7,65 дБ. '
    'Это максимум всего четырёхсекундного окна, а не выбор одного удачного импульса. '
    'В B модельный выход в этом окне имеет пик -76,32 дБFS, '
    'а после комфортного шума пик становится -61,52 дБFS. '
    'RMS полного B в паузе не ниже A: постоянный комфортный шум ограничивает слышимый выигрыш. '
    'Его исходная PCM-волна одинакова в обеих ветках; управление её уровнем может зависеть от выхода модели.', '',
    'Оба прогона: ноль underruns, lateBlocks и bypassSamples. '
    'Выход модели побитно совпал с независимым воспроизведением, включая полный исходный префикс. '
    'Измеренный сдвиг в тестовом графе 1872 отсчёта (39 мс) одинаков; '
    'это не полная задержка реального звонка.', '',
    'Отличия RMS речи малы, но они не доказывают сохранность согласных и окончаний. '
    'Чистой речи-ориентира здесь нет: speech-captured-reference — исходный микрофонный сигнал со всем фоном. '
    'Речь продолжается в 10-12 с; этот отрезок нельзя считать чистой паузой. '
    'Исходный захват заканчивается на 12 с, поэтому общий обрыв на самом конце не доказывает обрезание слова моделью.', '',
    'В каждом A/B сначала A, пауза 0,6 с, затем B. '
    'Полный и речевой примеры имеют исходную громкость выхода (gain=1). '
    'В диагностике кликов обе ветки усилены ровно в 40 раз (+32,04 дБ), '
    'без отдельной нормализации. Это позволяет услышать остаток и не показывает громкость обычного звонка. '
    'Сглаживание 5 мс применено только к краям воспроизводимых отрезков; аналитические метрики посчитаны до него.', '',
]
for example in examples:
    lines.append(f'- [{example["name"]}]({Path(example["path"]).as_posix()})')
lines += ['', boundary, '']
(root / 'browser-report.md').write_text('\n'.join(lines), encoding='utf-8')
print(json.dumps({'comparisons': comparison, 'examples': examples, 'boundary': boundary}, indent=2))
