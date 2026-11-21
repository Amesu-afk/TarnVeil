"""Check the trained parent with real pre-roll and finite backward, no updates."""
import argparse
import json
from pathlib import Path
import time

import numpy as np
import torch

from erb_core_model import ErbCoreCRN
from erb_expanded_training import Sampler, context_prediction, objective, save_json, sha, spectrum
from click_peak_loss import fine_synthesize

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--study', type=Path, required=True)
args = p.parse_args()
root, study = args.output, args.study
root.mkdir(exist_ok=False)
checkpoint = study / 'checkpoint-20000.pt'
result = json.loads((study / 'training-result.json').read_text())
assert result['complete'] and sha(checkpoint) == result['checkpointSha256']
torch.set_num_threads(2)
torch.manual_seed(2026102452)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
device = torch.device('cuda')
model = ErbCoreCRN().to(device).train()
model.load_state_dict(torch.load(checkpoint, map_location='cpu', weights_only=False)['state'])
sources = json.loads((study / 'training-sources.json').read_text())
sampler = Sampler(sources, 2026102451, 4)
batch = sampler.batch()
with torch.no_grad():
    x = torch.as_tensor(batch[0], device=device)
    raw = spectrum(x, torch.hann_window(480, device=device))
    zeros = raw.new_zeros(6, 1200, 257, 2)
    direct = model(torch.cat([zeros, raw], 1))[0][:, 1200:]
    expected = fine_synthesize(direct)[:, 304:304 + x.shape[-1]]
    actual = context_prediction(model, batch, device, context=dict(samples=288000, kind='zero'))[0]
    difference = float((expected - actual).abs().max())
    torch.testing.assert_close(actual, expected, rtol=1e-5, atol=1e-6)
rows = []
for kind, seconds in [('cold', 0), ('zero', .3), ('noise', 1.2), ('speech', 3.7), ('zero', 6.)]:
    batch = sampler.batch(2)
    context = dict(samples=round(seconds * 48000), kind='zero' if kind == 'cold' else kind,
                   noisePeakDbfs=-55)
    if kind == 'speech':
        context['previousBatch'] = sampler.batch(2)
    model.zero_grad(set_to_none=True)
    torch.cuda.reset_peak_memory_stats()
    started = time.perf_counter()
    loss, _ = objective(model, batch, device, context=context)
    loss.backward()
    assert torch.isfinite(loss) and all(torch.isfinite(v.grad).all()
        for v in model.parameters() if v.grad is not None)
    torch.cuda.synchronize()
    rows.append(dict(kind=kind, seconds=seconds, loss=float(loss.detach()),
        secondsPerMicrobatch=time.perf_counter() - started,
        peakAllocatedBytes=torch.cuda.max_memory_allocated()))
value = dict(parentCheckpointSha256=sha(checkpoint),
    trainedWholeVsWarmSplitMaxPcmDifference=difference,
    finiteContextBackward=True, optimizerUpdates=0, rows=rows,
    sourceSha256=sha(Path(__file__)), samplerSourceSha256=sha(Path(__file__).parent / 'erb_expanded_training.py'),
    boundary='Train-only preflight. Existing parent weights unchanged; no new optimizer steps or validation tuning.')
save_json(root / 'context-preflight.json', value)
print(json.dumps(value, indent=2), flush=True)
