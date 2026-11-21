"""Show event-loss scaling on one fixed public speech/click mixture."""
import argparse
import json
from pathlib import Path

import numpy as np

from erb_expanded_training import Sampler, save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--base', type=Path, required=True)
args = p.parse_args()
root = args.output
root.mkdir(exist_ok=False)
sampler = Sampler(json.loads((args.base / 'training-sources.json').read_text()), 2026102451, 4)
speech, noise, kind = sampler.pair(False)
assert kind == 'mouse'
speech, noise = speech.astype('float64'), noise.astype('float64')
speech *= 10 ** (-24 / 20) / np.sqrt(np.mean(speech ** 2))
shape = noise / np.max(np.abs(noise))
peaks = np.max(np.abs(shape.reshape(-1, 480)), axis=1)
event = np.repeat(np.convolve((peaks > .15).astype(float), np.ones(3), mode='same') > 0, 480)
voice_energy = float(np.sum(speech ** 2 * event))
rows = []
for level in [-50, -42, -34, -26]:
    n = shape * 10 ** (level / 20)
    power = float(np.sum(n * n * event))
    rows.append(dict(noisePeakDbfs=level, eventNoiseEnergy=power,
        eventSpeechEnergy=voice_energy, oldIdentityEventLoss=power / (power + .1 * voice_energy),
        noiseNormalizedIdentityEventLoss=float(np.log(2))))
value = dict(voiceRmsDbfs=-24, kind=kind, rows=rows,
    sourceSha256=sha(Path(__file__)), corpusSha256=sha(args.base / 'training-sources.json'),
    boundary='Analytical pass-through reference,error=noise. This measures the event term only, '
        'not total gradient or perceptual quality. Identical source/time;only click level changes. '
        'Noise-normalized log1p is a hypothesis for the next controlled experiment,not a proven filter.')
save_json(root / 'loss-audit.json', value)
text = ['# Проверка веса слабых щелчков в функции потерь', '',
    'Одна и та же публичная речь и запись мыши. Голос нормирован до −24 дБ RMS. '
    'Проверяется пропуск щелчка без обработки: ошибка в точности равна добавленному шуму.', '',
    '| Пик щелчка | Прежний event loss | Нормировка по энергии шума с log1p |',
    '|---:|---:|---:|']
for row in rows:
    text.append(f"| {row['noisePeakDbfs']} дБFS | {row['oldIdentityEventLoss']:.6f} | "
                f"{row['noiseNormalizedIdentityEventLoss']:.6f} |")
text += ['', 'В прежнем знаменателе присутствует 0.1 энергии речи. При слабом щелчке '
    'она доминирует и сильно уменьшает значение этого слагаемого. Здесь один и тот же '
    'неудалённый щелчок на −50 дБ получает примерно в 242 раза меньший event loss, чем на −26 дБ.', '',
    'Это не доказательство того, что остальные потери или все градиенты ведут себя так же. '
    'Следующий тест должен оставить модель, данные, оптимизатор и остальные потери одинаковыми '
    'и сравнить две ветки. Критерии сохранности речи остаются прежними.']
(root / 'report.md').write_text('\n'.join(text) + '\n', encoding='utf-8')
print(json.dumps(value, indent=2), flush=True)
