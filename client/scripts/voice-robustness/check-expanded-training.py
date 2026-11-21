"""Train-only sampler, precision, gradient and restart checks before fitting."""
import argparse
import copy
import json
from pathlib import Path
import time

import numpy as np
import torch

from erb_core_model import ErbCoreCRN
from erb_expanded_training import Sampler, checkpoint, objective, save_json, sha


def main():
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path)
    args = p.parse_args()
    root = args.output
    sources = json.loads((root / 'training-sources.json').read_text())
    torch.set_num_threads(2)
    torch.manual_seed(2026102441)
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    sampler = Sampler(sources, 2026102441, 4)
    batches = []
    for i in range(20):
        batch = sampler.batch()
        assert batch[0].shape == (6, 192000)
        assert np.isfinite(batch[0]).all() and np.max(np.abs(batch[0])) < .98
        np.testing.assert_allclose(batch[0][:4], batch[1][:4] + batch[2], rtol=0, atol=0)
        assert np.max(np.abs(batch[1][5])) == 0
        if i < 2:
            # Restart equivalence uses short excerpts; throughput uses full4s.
            batches.append(tuple(v[..., :4800].copy() for v in batch))
    state = sampler.state()
    next_batch = sampler.batch()
    sampler.restore(state)
    for a, b in zip(next_batch, sampler.batch()):
        assert np.array_equal(a, b), 'Sampler RNG restart differs'
    device = torch.device('cuda')
    model = ErbCoreCRN().to(device)
    # Activate heads to cover backbone gradients, not only identity heads.
    with torch.no_grad():
        model.band_head.weight[:2].normal_(0, .001)
    optimizer = torch.optim.AdamW(model.parameters(), lr=.00001, weight_decay=0)
    objective(model, batches[0], device)[0].backward()
    optimizer.step()
    optimizer.zero_grad(set_to_none=True)
    plan_sha = 'preflight-only'
    restart_path = root / 'preflight-restart.pt'
    checkpoint(restart_path, model, optimizer, sampler, 1, plan_sha, [], 0)
    objective(model, batches[1], device)[0].backward()
    optimizer.step()
    expected = {k: v.detach().clone() for k, v in model.state_dict().items()}
    restored = ErbCoreCRN().to(device)
    restored_optimizer = torch.optim.AdamW(restored.parameters(), lr=.00001, weight_decay=0)
    payload = torch.load(restart_path, map_location='cpu', weights_only=False)
    restored.load_state_dict(payload['state'])
    restored_optimizer.load_state_dict(payload['optimizer'])
    torch.set_rng_state(payload['torchRng'])
    torch.cuda.set_rng_state_all(payload['cudaRng'])
    objective(restored, batches[1], device)[0].backward()
    restored_optimizer.step()
    difference = max(float((expected[k] - v).abs().max()) for k, v in restored.state_dict().items())
    assert difference < 1e-7, ('Full optimizer restart', difference)
    # Accumulation averages microbatch losses; clipping occurs only afterwards.
    first = ErbCoreCRN().to(device)
    first.load_state_dict(payload['state'])
    second = copy.deepcopy(first)
    for batch in batches:
        (objective(first, batch, device)[0] / len(batches)).backward()
    joint = sum(objective(second, batch, device)[0] for batch in batches) / len(batches)
    joint.backward()
    gradient_difference = max(float((a.grad - b.grad).abs().max())
        for a, b in zip(first.parameters(), second.parameters()) if a.grad is not None)
    assert gradient_difference < 2e-5, ('Accumulation mean', gradient_difference)
    del first, second, restored, optimizer, restored_optimizer
    batch = next_batch
    timings = {}
    for precision in ['float32', 'bfloat16']:
        if precision == 'bfloat16' and not torch.cuda.is_bf16_supported():
            continue
        model = ErbCoreCRN().to(device)
        model.load_state_dict(payload['state'])
        times = []
        losses = []
        torch.cuda.reset_peak_memory_stats()
        for i in range(4):
            model.zero_grad(set_to_none=True)
            torch.cuda.synchronize()
            started = time.perf_counter()
            loss, _ = objective(model, batch, device, precision)
            loss.backward()
            assert torch.isfinite(loss) and all(torch.isfinite(p.grad).all()
                for p in model.parameters() if p.grad is not None)
            torch.cuda.synchronize()
            if i:
                times.append(time.perf_counter() - started)
                losses.append(float(loss.detach()))
        timings[precision] = dict(secondsPerMicrobatch=float(np.median(times)),
            peakAllocatedBytes=torch.cuda.max_memory_allocated(), loss=float(np.mean(losses)))
        del model
        torch.cuda.empty_cache()
    selected = 'float32'
    if 'bfloat16' in timings:
        reference = timings['float32']
        mixed = timings['bfloat16']
        relative = abs(mixed['loss'] - reference['loss']) / max(1., abs(reference['loss']))
        mixed['relativeLossDifference'] = relative
        if relative < .01 and mixed['secondsPerMicrobatch'] < .85 * reference['secondsPerMicrobatch']:
            selected = 'bfloat16'
    physical = {'1': dict(secondsPerUpdate=4 * timings[selected]['secondsPerMicrobatch'],
        peakAllocatedBytes=timings[selected]['peakAllocatedBytes'])}
    for groups in [2, 4]:
        batch = sampler.batch(groups)
        model = ErbCoreCRN().to(device)
        model.load_state_dict(payload['state'])
        times = []
        torch.cuda.reset_peak_memory_stats()
        for i in range(3):
            model.zero_grad(set_to_none=True)
            torch.cuda.synchronize()
            started = time.perf_counter()
            loss, _ = objective(model, batch, device, selected)
            loss.backward()
            assert torch.isfinite(loss) and all(torch.isfinite(p.grad).all()
                for p in model.parameters() if p.grad is not None)
            torch.cuda.synchronize()
            if i:
                times.append(time.perf_counter() - started)
        physical[str(groups)] = dict(secondsPerUpdate=float(np.median(times)) * (4 // groups),
            peakAllocatedBytes=torch.cuda.max_memory_allocated())
        del model
        torch.cuda.empty_cache()
    # Leave GPU memory for the desktop and inference; compare equal effective
    # batches, and use accumulation when the physical batch exceeds this budget.
    eligible = [g for g in [1, 2, 4] if physical[str(g)]['peakAllocatedBytes'] < 4 * 1024**3]
    selected_groups = min(eligible, key=lambda g: physical[str(g)]['secondsPerUpdate'])
    result = dict(samplerMixtures=sampler.stats['mixtures'],
        samplerStats=sampler.stats, samplerRestartExact=True,
        optimizerRestartMaxParameterDifference=difference,
        accumulatedGradientMaxDifference=gradient_difference,
        compute=timings, selectedPrecision=selected,
        physicalBatchCompute=physical, selectedPhysicalGroups=selected_groups,
        selectedAccumulation=4 // selected_groups,
        sourceSha256=sha(Path(__file__)),
        boundary='Train-only checks. Numeric restart tolerance1e-7; this is not bit-exact GPU determinism. '
            'Mixed precision is eligible only with finite gradients, <1% loss difference and >15% measured speedup. '
            'No validation targets used to choose compute precision.')
    save_json(root / 'expanded-preflight.json', result)
    print(json.dumps(result, indent=2), flush=True)


if __name__ == '__main__':
    main()
