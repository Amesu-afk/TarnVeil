"""Interpolate nearby experimental weights; retain one model at inference time."""
import argparse
import math
from pathlib import Path
import sys
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--first', required=True)
parser.add_argument('--second', required=True)
parser.add_argument('--fraction', type=float, required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--project-root', help='Export a streaming ONNX next to the checkpoint')
args = parser.parse_args()
if not math.isfinite(args.fraction) or not 0 <= args.fraction <= 1:
    parser.error('--fraction must be finite and between 0 and 1')
torch.set_num_threads(2)
first, second = [torch.load(p, map_location='cpu', weights_only=True) for p in (args.first, args.second)]
if (first['model_config'] != second['model_config'] or first.get('conditioning') != second.get('conditioning')
        or first.get('transient_refiner') != second.get('transient_refiner')
        or first.get('time_refiner') != second.get('time_refiner')
        or first.get('feature_gain', {'target': .5, 'max': 32.}) != second.get('feature_gain', {'target': .5, 'max': 32.})
        or first['model'].keys() != second['model'].keys()):
    raise ValueError('Checkpoints must have matching architectures and conditioning')
weights = {}
for key, a in first['model'].items():
    b = second['model'][key]
    if a.shape != b.shape or a.dtype != b.dtype:
        raise ValueError(f'Checkpoint tensor mismatch: {key}')
    if a.is_floating_point():
        weights[key] = a * (1 - args.fraction) + b * args.fraction
        if not torch.isfinite(weights[key]).all():
            raise ValueError(f'Nonfinite interpolation: {key}')
    elif torch.equal(a, b):
        weights[key] = a.clone()
    else:
        raise ValueError(f'Cannot interpolate differing discrete state: {key}')
result = dict(first)
result.update(model=weights, interpolation={'first': str(Path(args.first).resolve()),
    'second': str(Path(args.second).resolve()), 'fraction': args.fraction}, production_candidate=False)
out = Path(args.output).resolve()
out.parent.mkdir(parents=True, exist_ok=True)
torch.save(result, out)
if args.project_root:
    sys.path.insert(0, str(Path(args.project_root).resolve()))
    from smartnet.model import SmartNetConfig
    from smartnet.export_onnx import SubframeExport
    from quiet_input_model import apply_feature_config, create_conditioned_model
    import onnx
    model = create_conditioned_model(SmartNetConfig(**result['model_config']), result).eval()
    apply_feature_config(model, result)
    model.load_state_dict(weights)
    h, p = model.initial_state(1)
    torch.onnx.export(SubframeExport(model, None), (torch.zeros(1, 1, 513, 2), h, p, torch.zeros(1, 1, 2, 257, 2)),
        str(out.with_suffix('.onnx')), input_names=['spectrum', 'hidden', 'previous_log_magnitude', 'fine_spectrum'],
        output_names=['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits'], opset_version=18, dynamo=False)
    onnx.checker.check_model(onnx.load(out.with_suffix('.onnx')))
print({'checkpoint': str(out), 'fraction': args.fraction, 'singleRuntimeModel': True})
