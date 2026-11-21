"""Decompose a mixture's predicted mask into speech damage and residual noise.

This is conditional linear decomposition, not a separate clean/noisy inference.
Speech/noise errors can cancel; report both components and reconstruction error.
"""
import argparse
import json
from pathlib import Path
import numpy as np
import torch
from wave_tail_loss import FineSynthesis

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--cache', required=True)
parser.add_argument('--targets', required=True)
parser.add_argument('--spectra', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
torch.set_num_threads(2)
cache, targets, spectra = Path(args.cache), Path(args.targets), Path(args.spectra)
manifest = json.loads((cache / 'frames.json').read_text('utf8'))
synth = FineSynthesis()
def read(path):
    values = np.fromfile(path, 'float32').reshape(-1, 257, 2)
    return values[..., 0] + 1j * values[..., 1]
def wave(value):
    real = np.stack((value.real, value.imag), -1).astype('float32')
    return synth(torch.from_numpy(real[None])).numpy()[0]
def ratio(before, after):
    return float(10 * np.log10(max(float(before), 1e-30) / max(float(after), 1e-30)))
rows = []
for scene in manifest['cases']:
    if scene['kind'] == 'clean':
        continue
    raw = read(cache / f"{scene['id']}-fine.f32")
    target = read(targets / f"{scene['id']}-fine.f32")
    for attenuation in [0, 15, 30]:
        level = 10 ** (-attenuation / 20)
        x, s = raw * level, target * level
        enhanced = read(spectra / f"{scene['id']}-{attenuation}.f32")
        mask = np.divide(enhanced, x, out=np.zeros_like(x), where=abs(x) > 1e-20)
        voice = wave(s)
        noise = wave(x - s)
        passed_voice = wave(mask * s)
        residual = wave(mask * (x - s))
        actual = wave(enhanced)
        start, stop = 48000 + 304, min(scene['samples'] - 480, 528000) + 304
        # Exactly the metric's non-overlapping 20 ms windows.
        stop = start + ((stop - start - 1) // 960) * 960
        def windows(audio):
            return audio[start:stop].reshape(-1, 960).astype('float64')
        v, n, damage, left = windows(voice), windows(noise), windows(passed_voice - voice), windows(residual)
        voice_power, noise_power = (v*v).mean(1), (n*n).mean(1)
        overlap = (voice_power > (.006*level)**2) & (noise_power > (.004*level)**2)
        pause = (voice_power < (.004*level)**2) & (noise_power > (.001*level)**2)
        row = {'scene': scene['id'], 'attenuation': attenuation,
               'reconstructionMaxError': float(np.max(abs(actual[:scene['samples']] - passed_voice[:scene['samples']] - residual[:scene['samples']]))) }
        for label, selected in [('overlap', overlap), ('pause', pause)]:
            if not selected.any():
                row[label] = None
                continue
            row[label] = {'windows': int(selected.sum()),
                          'speechPreservationDB': ratio((v[selected]**2).sum(), (damage[selected]**2).sum()),
                          'noiseAttenuationDB': ratio((n[selected]**2).sum(), (left[selected]**2).sum()),
                          'speechDamageEnergy': float((damage[selected]**2).sum()),
                          'residualNoiseEnergy': float((left[selected]**2).sum()),
                          'crossEnergy': float(2*(damage[selected]*left[selected]).sum())}
        rows.append(row)
Path(args.output).write_text(json.dumps({'boundary': __doc__, 'rows': rows}, indent=2), encoding='utf8')
print(json.dumps({'cases': len(rows), 'maxReconstructionError': max(x['reconstructionMaxError'] for x in rows)}))
