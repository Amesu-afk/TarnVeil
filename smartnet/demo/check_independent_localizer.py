"""Check split initialization, frozen detector and causal state contracts."""
import argparse
import json
from pathlib import Path
import sys
import numpy as np
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--cache', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
sys.path.insert(0, args.project_root)
from smartnet.model import SmartNetConfig
from quiet_input_model import create_conditioned_model, apply_feature_config
from time_refiner_model import split_pretrained_localizer

torch.set_num_threads(2)
torch.manual_seed(20261114)
checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
config = SmartNetConfig(**checkpoint['model_config'])
source = apply_feature_config(create_conditioned_model(config, checkpoint), checkpoint).eval()
source.load_state_dict(checkpoint['model'])
split_config = {**checkpoint, 'time_refiner': {**checkpoint['time_refiner'], 'independent_detector': True}}
model = apply_feature_config(create_conditioned_model(config, split_config), checkpoint).eval()
model.load_state_dict(split_pretrained_localizer(checkpoint['model']))
for name, value in model.named_parameters():
    value.requires_grad_(name.startswith('refiner.'))
cache = Path(args.cache)
scene = json.loads((cache/'frames.json').read_text('utf8'))['cases'][0]
x = torch.from_numpy(np.fromfile(cache/f"{scene['id']}-long.f32", 'float32').reshape(1, -1, 513, 2)[:, :32])
fine = torch.from_numpy(np.fromfile(cache/f"{scene['id']}-fine.f32", 'float32').reshape(1, -1, 2, 257, 2)[:, :32])
with torch.no_grad():
    hs, ps = source.initial_state(1)
    original = source(x, hs, ps, fine_spectrum=fine)[0]
    original_gate = source.local_click_logits.clone()
    h, p = model.initial_state(1)
    neutral = model(x, h, p, fine_spectrum=fine)[0]
    assert torch.equal(original, neutral) and torch.equal(original_gate, model.local_click_logits)
before = {k: v.clone() for k, v in model.state_dict().items() if not k.startswith('refiner.')}
optimizer = torch.optim.AdamW(model.parameters(), lr=.0003, weight_decay=0)
h, p = model.initial_state(1)
output = model(x, h, p, fine_spectrum=fine)[0]
loss = (output-fine.reshape(1, 64, 257, 2)).square().mean()
loss.backward()
assert any(v.grad is not None and v.grad.abs().sum() > 0 for v in model.refiner.parameters())
assert all(v.grad is None for v in model.detector.parameters())
optimizer.step()
assert all(torch.equal(v, model.state_dict()[k]) for k, v in before.items())
with torch.no_grad():
    h, p = model.initial_state(1)
    chunk, hc, pc, _ = model(x, h, p, fine_spectrum=fine)
    h, p = model.initial_state(1)
    pieces = []
    for at in range(32):
        y, h, p, _ = model(x[:, at:at+1], h, p, fine_spectrum=fine[:, at:at+1])
        pieces.append(y)
    stream_error = float((chunk-torch.cat(pieces, 1)).abs().max())
    state_error = float((hc-h).abs().max())
    assert stream_error < 2e-4 and state_error < 2e-4
    changed = x.clone(); changed[:, 16:] = torch.randn_like(changed[:, 16:])
    changed_fine = fine.clone(); changed_fine[:, 16:] = torch.randn_like(changed_fine[:, 16:])
    h, p = model.initial_state(1)
    future = model(changed, h, p, fine_spectrum=changed_fine)[0]
    assert torch.allclose(chunk[:, :32], future[:, :32], atol=2e-6, rtol=0)
result = {'passed': True, 'splitAudioExactlyNeutral': True, 'detectorLogitsExactlyPreserved': True,
          'detectorAndCoreFrozenAfterOptimization': True, 'correctionNetworkLearns': True,
          'chunkStreamMaxError': stream_error, 'stateMaxError': state_error, 'causalFutureCheck': True,
          'extraLookaheadSamples': 0, 'hiddenWidth': h.shape[-1],
          'boundary': 'Architecture and optimization checks, not perceptual-quality evidence'}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
