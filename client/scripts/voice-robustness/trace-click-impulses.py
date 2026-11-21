"""Explain known release-rule misses with input/model descriptors, never targets."""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf
import torch

p = argparse.ArgumentParser()
p.add_argument('--root', required=True)
a = p.parse_args()
repo = Path(__file__).resolve().parents[3]
root = Path(a.root).resolve()
assert not root.exists()
root.mkdir()
sys.path.insert(0, 'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig, TarnVeilSmartNet
torch.set_num_threads(2)
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
load = lambda p: json.loads(p.read_text(encoding='utf-8'))
checkpoint_path = repo / 'output/voice-quiet-click-repair-v2-20261021/encoder-1600.pt'
checkpoint = torch.load(checkpoint_path, map_location='cpu', weights_only=True)
model = TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval().cuda()
model.load_state_dict(checkpoint['model'])
corpus = repo / 'output/voice-quiet-click-repair-20261021/development/click'
manifest = load(corpus / 'cases.json')
reference_run = load(repo / 'output/voice-click-release-v2-20261021/run.json')
summary = []
for ident in ['p268-mouse0-a18', 'clean-p233-a18']:
    case = next(c for c in manifest['cases'] if c['id'] == ident)
    x, sr = sf.read(case['input'], dtype='float32')
    assert sr == 48000 and len(x) == 480000
    wave = torch.from_numpy(x)[None].cuda()
    long = torch.view_as_real(torch.stft(torch.nn.functional.pad(wave, (544, 0)), 1024, 480, 960, torch.hann_window(960, device='cuda'), center=False, return_complex=True).transpose(1, 2))
    raw = torch.view_as_real(torch.stft(torch.nn.functional.pad(wave, (304, 0)), 512, 240, 480, torch.hann_window(480, device='cuda'), center=False, return_complex=True).transpose(1, 2))
    with torch.no_grad():
        h, q = model.initial_state(1, 'cuda')
        enhanced, _, _, auxiliary = model(long, h, q, fine_spectrum=raw.reshape(1, -1, 2, 257, 2))
        waveform = torch.fft.irfft(torch.view_as_complex(raw.contiguous()), n=512).squeeze(0).cpu().numpy()
        pin = raw.square().sum(-1).sum(-1).squeeze(0).cpu().numpy()
        pout = enhanced.square().sum(-1).sum(-1).squeeze(0).cpu().numpy()
        speech = torch.sigmoid(auxiliary[0, :, 0]).cpu().numpy()
    rows = []
    previous_impulse = previous_recognized = False
    held = 0
    for frame, values in enumerate(waveform):
        ss = float(np.sum(values ** 2))
        energy = float(np.sum(values[:272] ** 2))
        peak = float(np.max(abs(values)))
        peak_at = int(np.argmax(abs(values)))
        crest = peak / max(float(np.sqrt(ss / 512)), 1e-12)
        slew = float(np.max(abs(np.diff(values)))) / max(peak, 1e-12)
        ratio = float(np.sqrt(pout[frame] / max(pin[frame], 1e-24)))
        impulse = bool(pin[frame] > 1e-16 and crest > 6 and slew > .3)
        recognized = bool(impulse and ratio <= .25)
        hold = bool(impulse and previous_impulse and previous_recognized and ratio > .5 and peak_at < 272 and energy > ss - energy)
        held += hold
        rows.append({'fineFrame': frame, 'startSample': frame * 240 - 304, 'peakAt': peak_at,
                     'peakSourceSample': frame * 240 - 304 + peak_at,
                     'crest': crest, 'slewRatio': slew, 'knownEnergyFraction': energy / max(ss, 1e-24),
                     'inputPower': float(pin[frame]), 'modelAmplitudeRatio': ratio,
                     'speechProbability': float(speech[frame // 2]),
                     'impulse': impulse, 'recognized': recognized, 'wouldHoldV2': hold})
        previous_impulse, previous_recognized = impulse, recognized
    old = next(r for r in reference_run['rows'] if r['id'] == ident)
    selected = [r for r in rows if r['wouldHoldV2'] or (ident.startswith('p268') and (217 <= r['fineFrame'] <= 223 or 466 <= r['fineFrame'] <= 474))]
    record = {'id': ident, 'inputSha256': sha(Path(case['input'])), 'v2HoldsFromNativeDescriptors': held,
              'referenceV2Holds': old['heldSubframes'], 'selected': selected}
    (root / (ident + '.json')).write_text(json.dumps({'summary': record, 'frames': rows}, indent=2), encoding='utf-8')
    summary.append(record)
result = {'checkpointSha256': sha(checkpoint_path), 'scriptSha256': sha(Path(__file__)), 'rows': summary,
          'boundary': 'Known development, native full-sequence diagnostic rather than exact WASM replay. No target waveform, speaker enrollment, private voice, rule fitting during inference or runtime integration.'}
(root / 'summary.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result, indent=2))
