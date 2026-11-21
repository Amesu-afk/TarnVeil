"""Development-only gate diagnosis using separately known added noise."""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
import torch
import torch.nn.functional as F

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--cache', required=True)
parser.add_argument('--target-cache', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model, apply_feature_config

torch.set_num_threads(2)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
model = create_conditioned_model(SmartNetConfig(**checkpoint['model_config']), checkpoint).cuda().eval()
apply_feature_config(model, checkpoint)
model.load_state_dict(checkpoint['model'])
if not getattr(model, 'localized_gate', False):
    raise ValueError('Checkpoint has no supervised gate')
cache, target_cache = Path(args.cache), Path(args.target_cache)
scenes = json.loads((target_cache / 'frames.json').read_text('utf8'))['cases']
rows = []
with torch.inference_mode():
    for scene in scenes:
        ident, frames = scene['id'], scene['frames']
        long = np.fromfile(cache / f'{ident}-long.f32', 'float32').reshape(1, frames, 513, 2)
        fine = np.fromfile(cache / f'{ident}-fine.f32', 'float32').reshape(1, frames, 2, 257, 2)
        clean = np.fromfile(target_cache / f'{ident}-fine.f32', 'float32').reshape(1, frames*2, 257, 2)
        noise = F.linear(torch.from_numpy(fine.reshape(clean.shape)-clean).cuda().flatten(-2), model.ifft_basis).abs()
        threshold = max(float(noise.max())*.04, .00002)
        labels = (noise > threshold)[0, 200:, 16:-16].flatten()
        for attenuation in [0, 15, 30]:
            level = 10**(-attenuation/20)
            h, p = model.initial_state(1, 'cuda')
            gates = []
            for at in range(0, frames, 96):
                x = torch.from_numpy(long[:, at:at+96]*level).cuda()
                f = torch.from_numpy(fine[:, at:at+96]*level).cuda()
                _, h, p, _ = model(x, h, p, fine_spectrum=f)
                gates.append(torch.sigmoid(model.local_click_logits)[0])
            gate = torch.cat(gates)[200:, 16:-16].flatten()
            positive, negative = gate[labels], gate[~labels]
            counts = []
            for cut in [.1, .25, .5, .75, .9]:
                marked = gate > cut
                tp, fp = int((marked & labels).sum()), int((marked & ~labels).sum())
                counts.append({'cut': cut, 'precision': tp/max(tp+fp, 1) if tp+fp else None,
                               'recall': tp/max(int(labels.sum()), 1) if labels.any() else None,
                               'falsePositiveRate': fp/max(int((~labels).sum()), 1), 'truePositiveSamples': tp,
                               'falsePositiveSamples': fp})
            rows.append({'scene': ident, 'attenuation': attenuation, 'knownNoiseFraction': float(labels.float().mean()),
                         'meanGateOnNoise': float(positive.mean()) if positive.numel() else None,
                         'meanGateOutsideNoise': float(negative.mean()) if negative.numel() else None,
                         'thresholds': counts})
result = {'checkpoint': str(Path(args.checkpoint).resolve()), 'rows': rows,
          'boundary': 'Development probes; windowed sample labels, dependent samples and uncalibrated scores. Not physical click-removal or perceptual-quality evidence.'}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
noisy = [r for r in rows if r['meanGateOnNoise'] is not None]
print(json.dumps({'cases': len(rows), 'medianGateOnNoise': float(np.median([r['meanGateOnNoise'] for r in noisy])),
                  'medianGateOutsideNoise': float(np.median([r['meanGateOutsideNoise'] for r in rows]))}))
