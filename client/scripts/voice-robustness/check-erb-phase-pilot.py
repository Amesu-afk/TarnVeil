"""Check exact transfer, restricted gradients and resource cost before fitting."""
import argparse
import json
from pathlib import Path
import time

import numpy as np
import torch

from erb_core_model import ErbCoreCRN
from erb_expanded_training import Sampler, context_prediction, make_model, objective, save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--base', type=Path, required=True)
args = p.parse_args()
root, base_root = args.output, args.base
root.mkdir(exist_ok=False)
checkpoint = base_root / 'checkpoint-22000.pt'
complete = json.loads((base_root / 'study-status.json').read_text())
assert complete['complete'] and complete['lastEvaluatedOptimizerStep'] == 22000
state = torch.load(checkpoint, map_location='cpu', weights_only=False)['state']
torch.set_num_threads(2)
torch.manual_seed(2026102454)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
device = torch.device('cuda')
base = ErbCoreCRN().to(device).eval()
base.load_state_dict(state)
model = make_model(dict(modelKind='erb-phase-context', phaseAdapterOnly=True)).to(device).train()
model.load_base_state(state)
sources = json.loads((base_root / 'training-sources.json').read_text())
sampler = Sampler(sources, 2026102454, 4)
batch = sampler.batch(2)
context = dict(samples=144000, kind='zero')
with torch.no_grad():
    original = context_prediction(base, batch, device, context=context)[0]
    transferred = context_prediction(model, batch, device, context=context)[0]
    difference = float((original - transferred).abs().max())
    torch.testing.assert_close(transferred, original, atol=1e-7, rtol=1e-5)
del base
rows = []
for kind, seconds in [('cold', 0), ('zero', 6), ('noise', 2), ('speech', 4)]:
    context = dict(samples=round(seconds * 48000), kind='zero' if kind == 'cold' else kind,
                   noisePeakDbfs=-55)
    if kind == 'speech':
        context['previousBatch'] = sampler.batch(2)
    model.zero_grad(set_to_none=True)
    torch.cuda.reset_peak_memory_stats()
    torch.cuda.synchronize()
    started = time.perf_counter()
    loss, _ = objective(model, batch, device, context=context)
    loss.backward()
    torch.cuda.synchronize()
    assert torch.isfinite(loss)
    assert all(torch.isfinite(p.grad).all() for p in model.parameters() if p.grad is not None)
    assert all(p.grad is None for p in model.parameters() if not p.requires_grad)
    assert float(model.fine_head.phase[-1].weight.grad.abs().sum()) > 0
    rows.append(dict(kind=kind, seconds=seconds, loss=float(loss.detach()),
        secondsPerMicrobatch=time.perf_counter() - started,
        peakAllocatedBytes=torch.cuda.max_memory_allocated()))
for name, value in state.items():
    target = 'fine_head.base.' + name[len('fine_head.'):] if name.startswith('fine_head.') else name
    assert torch.equal(value, model.state_dict()[target].cpu())
trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
assert trainable == 146
model = model.cpu().eval()
torch.set_num_threads(1)
probe = torch.randn(1, 100, 257, 2) * .02
times, history = [], None
with torch.no_grad():
    for i in range(100):
        started = time.perf_counter()
        _, history = model(probe[:, i:i + 1], history)
        if i >= 20:
            times.append((time.perf_counter() - started) * 1000)
result = dict(initialTransferMaxPcmDifference=difference, trainableParameters=trainable,
    frozenBaseUnchanged=True, finiteGradients=True, preflightOptimizerUpdates=0,
    compute=rows, nativeCpuOneFrameMs=dict(p50=float(np.median(times)), p95=float(np.percentile(times, 95))),
    parentCheckpointSha256=sha(checkpoint), samplerSourceSha256=sha(Path(__file__).parent / 'erb_expanded_training.py'),
    sourceSha256=sha(Path(__file__)),
    boundary='Train-only preflight; parent weights unchanged and no optimizer steps. '
        'Native PyTorch timing excludes DSP,guard,WASM,codec,and physical-device deadlines.')
save_json(root / 'phase-preflight.json', result)
print(json.dumps(result, indent=2), flush=True)
