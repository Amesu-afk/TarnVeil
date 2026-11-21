"""Prepare/score a fixed additive-floor experiment, without training or microphone access."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

p = argparse.ArgumentParser()
p.add_argument('mode', choices=['prepare', 'score'])
p.add_argument('--root', default='output/playwright/comfort-floor-ablation-20261022')
a = p.parse_args()
repo = Path(__file__).resolve().parents[3]
root = (repo / a.root).resolve()
scripts = Path(__file__).parent
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
db = lambda value: float(20 * np.log10(max(float(value), 1e-20)))
rms = lambda x: float(np.sqrt(np.mean(x * x)))


def read(path):
    x, rate = sf.read(path, dtype='float64')
    assert rate == 48000 and x.ndim == 1 and np.isfinite(x).all()
    return x


if a.mode == 'prepare':
    assert not root.exists(), 'Never overwrite an experiment'
    root.mkdir()
    cases = []
    for plan_root, private in [
        (repo / 'output/voice-click-audibility-20261021', False),
        (repo / 'output/voice-mic-click-check-20261021/take-2/browser', True),
    ]:
        checked = load(plan_root / 'browser-results.json')
        assert checked['allHealthy'] and checked['allExactReplay']
        for plan in load(plan_root / 'browser-plans.json'):
            if plan['modelIdentity']['branch'] != 'candidate':
                continue
            ident = plan['cases'][0]
            assert plan['modelIdentity']['sha256'] == '622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13'
            folder = Path(plan['output']) / (ident + '--protect12-bounded-v1')
            metadata = load(folder / 'metadata.json')
            row = next(r for r in checked['rows'] if r['scene'] == ident and r['branch'] == 'candidate')
            assert row['metadataSha256'] == sha(folder / 'metadata.json')
            n = len(read(Path(plan['corpus']) / metadata['scene']['input']))
            offset = metadata['sourceStartFrame'] - metadata['captureStartFrame'] + metadata['stats']['playbackDelaySamples']
            x = read(folder / 'model.wav')[offset:offset + n]
            assert len(x) == n
            destination = root / (ident + '.wav')
            sf.write(destination, x, 48000, subtype='FLOAT')
            assert np.array_equal(x, read(destination))
            cases.append({
                'id': ident, 'input': destination.name, 'samples': n,
                'sha256': sha(destination), 'private': private,
                'sourceModelCapture': str(folder / 'model.wav'),
                'sourceModelCaptureSha256': sha(folder / 'model.wav'),
                'sourceMetadataSha256': sha(folder / 'metadata.json'),
                'windows': plan.get('windows', [['pause', 1, 3], ['speech', 3.2, 6.8], ['late-pause', 7.25, 9], ['silence', 9.5, 10]]),
            })
    plan = {
        'gainReductionDb': 12, 'gainFactor': 10 ** (-12 / 20),
        'decision': 'One fixed 12 dB reduction of existing injected comfort noise only; no sweep, model update, speech gain/threshold change or private-voice optimization.',
        'comfortSeed': 2026102222, 'cases': cases,
        'modules': {name: sha(repo / 'client/src/lib/audio' / (name + '.ts')) for name in ['comfortNoise', 'voiceLeveler']},
        'harness': {name: sha(scripts / name) for name in ['comfort-floor-ablation.mjs', 'serve-comfort-floor-ablation.mjs', 'public-audit-source-worklet.mjs', 'chain-probe-runtime.mjs']},
        'scope': 'Post-stage replay of precomputed fixed repair1600 output. Shared voice/leveler and single comfort source split to both branches in one graph. A current comfort, B same comfort scaled -12 dB. Public reused development scenes first, private saved take last. No microphone, training, NN inference, live-call/AEC or deployment claim.',
    }
    (root / 'plan.json').write_text(json.dumps(plan, indent=2), encoding='utf-8')
    (root / 'human-feedback-previous-model-comparison.json').write_text(json.dumps({
        'userText': 'Да лучше стало\nВ B клики и вправду тише и голос не страдает',
        'appliesTo': str(repo / 'output/voice-mic-click-check-20261021/take-2/browser-listening/manifest.json'),
        'manifestSha256': sha(repo / 'output/voice-mic-click-check-20261021/take-2/browser-listening/manifest.json'),
        'scope': 'User accepts audible improvement for these take-2 examples only; no universal quality/release approval.',
    }, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'cases': len(cases), 'fixedFloorReductionDb': 12, 'noNewMicrophone': True}))
else:
    plan = load(root / 'plan.json')
    for name, digest in plan['modules'].items():
        assert sha(repo / 'client/src/lib/audio' / (name + '.ts')) == digest
    for name, digest in plan['harness'].items():
        assert sha(scripts / name) == digest
    rows = []
    output = root / 'listening'
    output.mkdir(exist_ok=True)
    examples = []
    for case in plan['cases']:
        folder = root / case['id']
        metadata = load(folder / 'metadata.json')
        assert metadata['case'] == case and metadata['gainFactor'] == plan['gainFactor']
        assert metadata['failures'] == []
        offset = metadata['sourceStartFrame'] - metadata['captureStartFrame']
        n = case['samples']
        signals = {name: read(folder / (name + '.wav'))[offset:offset + n] for name in ['input', 'voice', 'A', 'B', 'comfort']}
        assert all(len(x) == n for x in signals.values())
        assert sha(root / case['input']) == case['sha256']
        assert np.array_equal(signals['input'], read(root / case['input']))
        errors = {branch: float(np.max(abs(signals[branch] - (signals['voice'] + factor * signals['comfort']))))
                  for branch, factor in [('A', 1.), ('B', plan['gainFactor'])]}
        assert max(errors.values()) < 1e-7, 'Only additive comfort may differ'
        inactive = signals['comfort'] == 0
        exact_when_inactive = bool(np.array_equal(signals['A'][inactive], signals['B'][inactive]))
        # The warmup can make comfort decay nonzero throughout a particular clip.
        # Identity is meaningful only for samples where the measured comfort is zero.
        assert exact_when_inactive
        windows = []
        for label, start, end in case['windows']:
            sl = slice(round(start * 48000), round(end * 48000))
            levels = {key: {'peakDbfs': db(np.max(abs(x[sl]))), 'rmsDbfs': db(rms(x[sl]))} for key, x in signals.items() if key != 'input'}
            windows.append({'name': label, 'start': start, 'end': end, 'levels': levels,
                            'peakReductionDb': levels['A']['peakDbfs'] - levels['B']['peakDbfs'],
                            'rmsReductionDb': levels['A']['rmsDbfs'] - levels['B']['rmsDbfs']})
        rows.append({'id': case['id'], 'private': case['private'], 'sharedSpeechPath': True,
                     'additiveIdentityMax': errors, 'identicalWhenComfortIsZero': exact_when_inactive,
                     'zeroComfortSampleCount': int(np.sum(inactive)), 'windows': windows,
                     'captureHashes': {name: sha(folder / (name + '.wav')) for name in signals},
                     'metadataSha256': sha(folder / 'metadata.json')})
        # These are floor comparisons on the SAME model, not another denoiser A/B.
        if case['id'] in ['p268-mouse0-a18', 'razer-mic-12s']:
            clips = [('pause', 1, 3, 40.), ('speech', 3.2, 6.8, 1.)] if not case['private'] else [('pause', 2, 6, 40.), ('speech', 6, 12, 1.)]
            for name, start, end, gain in clips:
                parts = []
                for branch in ['A', 'B']:
                    x = signals[branch][round(start * 48000):round(end * 48000)].copy() * gain
                    assert np.max(abs(x)) < 1
                    x[:240] *= np.linspace(0, 1, 240)
                    x[-240:] *= np.linspace(1, 0, 240)
                    parts.append(x)
                path = output / (case['id'] + '--' + name + '--AB.wav')
                sf.write(path, np.concatenate([parts[0], np.zeros(28800), parts[1]]), 48000, subtype='PCM_24')
                examples.append({'id': case['id'], 'segment': name, 'sourceInterval': [start, end], 'sameGainBothParts': gain,
                                 'path': str(path), 'sha256': sha(path), 'A': 'same repair1600, current comfort', 'B': 'same repair1600, comfort -12 dB'})
    result = {'rows': rows, 'examples': examples, 'planSha256': sha(root / 'plan.json'), 'scorerSha256': sha(Path(__file__)), 'scope': plan['scope']}
    (root / 'results.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    lines = [
        '# Добавляемый фон: отдельный эксперимент -12 дБ', '',
        'Предыдущее сравнение рабочей модели с repair1600 пользователь оценил: '
        '«В B клики и вправду тише и голос не страдает». Это относится к примерам второй записи Razer. '
        'Оценка и хеш предыдущего набора сохранены отдельно.', '',
        'В ЭТОМ сравнении A и B используют одну и ту же repair1600. '
        'A — прежний уровень комфортного шума, B — тот же добавляемый шум на 12 дБ тише. '
        'Коэффициент выбран и записан до запуска, без перебора на приватной речи.', '',
        'В одном браузерном аудиографе один сохранённый выход модели проходит один выравниватель; '
        'его выход без дополнительного подавления подключён к обеим веткам. '
        'Один источник комфортного шума подключён к A напрямую, к B через коэффициент 10^(-12/20). '
        'Контроллеры не получают сигнал подмешанного шума. '
        'Записываются вход, общий голос после выравнивателя, A, B и отдельно комфортный шум. '
        'Проверяется весь файл: A=голос+шум, B=голос+шум*коэффициент с погрешностью float32.', '',
        '| Пример | Окно | Снижение пика, дБ | Снижение RMS, дБ |',
        '|---|---|---:|---:|',
    ]
    for row in rows:
        for window in row['windows']:
            if window['name'] in ['pause', 'mouse', 'silence']:
                lines.append(f'| {row["id"]} | {window["name"]} | {window["peakReductionDb"]:.3f} | {window["rmsReductionDb"]:.3f} |')
    lines += [
        '',
        'Снижение добавляемого фона не меняет само подавление щелчков моделью. '
        'Известный тихий щелчок p268-mouse0-a18 остаётся отдельной проблемой. '
        'В его ранней паузе пик A=-45,29 дБFS, B=-44,88 дБFS: снижение шума не улучшает этот пик '
        'и из-за сложения сигналов делает его на 0,41 дБ выше; общий голосовой/шумовой выход самой модели одинаков. '
        'Эти общедоступные примеры уже использовались в разработке; это не свежая независимая выборка.', '',
        'В прослушивании пауз обе части усилены в 40 раз (+32,04 дБ). '
        'Речевые части имеют исходную громкость выхода. '
        'Отдельной нормализации A/B нет, по краям одинаковое сглаживание 5 мс, между частями 0,6 с тишины. '
        'Razer: речь продолжается до конца 12-секундного исходного файла; его конец не используется как чистая пауза.', '',
    ]
    for example in examples:
        lines.append(f'- [{example["id"]} {example["segment"]} A/B]({Path(example["path"]).as_posix()})')
    lines += ['', 'Использованы сохранённые файлы, новый доступ к микрофону отсутствует. '
              'Нейросеть в этом прогоне не запускалась повторно, применялся ранее проверенный её выход. '
              'Нет обучения или настройки на голосе пользователя, измерения AEC/сетевого звонка, '
              'изменения рабочего кода приложения, модели или публикации.', '']
    (root / 'report.md').write_text('\n'.join(lines), encoding='utf-8')
    print(json.dumps({'rows': [{k: row[k] for k in ['id', 'additiveIdentityMax', 'identicalWhenComfortIsZero', 'windows']} for row in rows]}, indent=2))
