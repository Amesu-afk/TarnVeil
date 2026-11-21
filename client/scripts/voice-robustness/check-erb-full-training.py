"""Full-network gradient/resource checks on the expanded audited pool."""
import argparse
import json
from pathlib import Path
import time

import torch

from erb_expanded_training import Sampler, make_model, objective, save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--parent', type=Path, required=True)
p.add_argument('--result-name', default='full-preflight.json')
args = p.parse_args()
root = args.output
assert Path(args.result_name).name == args.result_name and args.result_name.endswith('.json')
assert not (root / args.result_name).exists()
torch.set_num_threads(2)
torch.manual_seed(2026102460)
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
checkpoint = args.parent / 'checkpoint-1000.pt'
assert json.loads((args.parent / 'study-status.json').read_text())['complete']
model = make_model(dict(modelKind='erb-phase-context', phaseAdapterOnly=False)).cuda().train()
state = torch.load(checkpoint, map_location='cpu', weights_only=False)
model.load_state_dict(state['state'], strict=True)
sources = json.loads((root / 'training-sources.json').read_text())
sampler = Sampler(sources, 2026102460, 4, speaker_sampling='sqrt-duration', noise_peak_db_range=(-54, -18))
for _ in range(12):
    sampler.batch()
assert sampler.stats['speechDatasetChoices'].get('Hi-Fi-TTS-clean', 0) > 0
rows = []
for groups in [1, 2]:
    batch = sampler.batch(groups)
    for kind in ['speech-scaled', 'noise-normalized']:
        model.zero_grad(set_to_none=True)
        torch.cuda.empty_cache()
        torch.cuda.reset_peak_memory_stats()
        torch.cuda.synchronize()
        started = time.perf_counter()
        loss, parts = objective(model, batch, torch.device('cuda'),
            context=dict(samples=288000, kind='zero'), event_loss_kind=kind)
        loss.backward()
        torch.cuda.synchronize()
        assert torch.isfinite(loss)
        assert all(p.grad is not None and torch.isfinite(p.grad).all() for p in model.parameters())
        encoder_norm = float(model.encoder[0].conv.weight.grad.norm())
        recurrent_norm = float(model.memory.weight_ih_l0.grad.norm())
        assert encoder_norm > 0 and recurrent_norm > 0
        rows.append(dict(physicalTracks=6*groups, kind=kind, loss=float(loss.detach()),
            eventLoss=float(parts[-1]), encoderGradientNorm=encoder_norm,
            recurrentGradientNorm=recurrent_norm, secondsPerMicrobatch=time.perf_counter()-started,
            peakAllocatedBytes=torch.cuda.max_memory_allocated(), finiteAllGradients=True))
result = dict(trainableParameters=sum(p.numel() for p in model.parameters() if p.requires_grad),
    rows=rows, samplerStats=sampler.stats, optimizerUpdates=0,
    warmStartCheckpoint=str(checkpoint), warmStartCheckpointSha256=sha(checkpoint),
    sourceSha256=sha(Path(__file__)), samplerSourceSha256=sha(Path(__file__).parent/'erb_expanded_training.py'),
    selectedPhysicalGroups=2, selectedAccumulation=2,
    boundary='All1,784,358parameters enabled. Native train-only preflight,not quality acceptance. '
        'Expanded sources and44.1->48k reading exercised;new full optimizer will be used.')
assert result['trainableParameters'] == 1784358
assert max(r['peakAllocatedBytes'] for r in rows) < 5 * 1024**3
save_json(root / args.result_name, result)
print(json.dumps(result, indent=2), flush=True)
