"""Restore selected decoder modules; export one experimental streaming model."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import onnx
import torch


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--candidate', required=True)
parser.add_argument('--original', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--scope', choices=['head', 'last', 'decoder', 'input', 'encoders'], default='last')
args = parser.parse_args()
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from smartnet.export_onnx import SubframeExport
from quiet_input_model import LevelConditionedSmartNet, apply_feature_config

torch.set_num_threads(2)
candidate = torch.load(args.candidate, map_location='cpu', weights_only=True)
original = torch.load(args.original, map_location='cpu', weights_only=True)
if (candidate.get('conditioning') != 'held-level'
        or candidate['model_config'] != original['model_config']
        or candidate['model'].keys() != original['model'].keys()):
    raise ValueError('Matching held-level architecture and state keys required')
prefixes = {
    'head': ['mask_head.'],
    'last': ['decoder3.', 'mask_head.'],
    'decoder': ['decoder1.', 'decoder2.', 'decoder3.', 'mask_head.'],
    'input': ['encoder1.'],
    'encoders': ['encoder1.', 'encoder2.', 'encoder3.', 'encoder4.'],
}[args.scope]
weights, restored = {}, []
for key, value in candidate['model'].items():
    source = original['model'][key]
    if value.shape != source.shape or value.dtype != source.dtype:
        raise ValueError(f'Checkpoint tensor mismatch: {key}')
    if any(key.startswith(prefix) for prefix in prefixes):
        restored.append(key)
        value = source
    if value.is_floating_point() and not torch.isfinite(value).all():
        raise ValueError(f'Nonfinite checkpoint tensor: {key}')
    weights[key] = value.clone()
if any(not any(key.startswith(prefix) for key in restored) for prefix in prefixes):
    raise ValueError('Requested module absent from checkpoint')
result = {**candidate, 'model': weights, 'restoredModules': prefixes,
          'production_candidate': False,
          'restoration': {
              'candidate': str(Path(args.candidate).resolve()),
              'candidateSha256': digest(args.candidate),
              'original': str(Path(args.original).resolve()),
              'originalSha256': digest(args.original),
              'scope': args.scope,
          }}
model = apply_feature_config(
    LevelConditionedSmartNet(SmartNetConfig(**result['model_config'])), result).eval()
model.load_state_dict(weights)
out = Path(args.output).resolve()
if out.suffix.lower() != '.pt':
    parser.error('--output must end in .pt')
out.parent.mkdir(parents=True, exist_ok=True)
torch.save(result, out)
h, p = model.initial_state(1)
graph = out.with_suffix('.onnx')
torch.onnx.export(SubframeExport(model, None),
    (torch.zeros(1, 1, 513, 2), h, p, torch.zeros(1, 1, 2, 257, 2)),
    str(graph), input_names=['spectrum', 'hidden', 'previous_log_magnitude', 'fine_spectrum'],
    output_names=['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits'],
    opset_version=18, dynamo=False)
onnx.checker.check_model(onnx.load(graph))
manifest = {'checkpointSha256': digest(out), 'modelSha256': digest(graph),
            'restoredStateKeys': restored, 'restoration': result['restoration'],
            'singleNetwork': True, 'acceptedForProduction': False}
out.with_suffix('.json').write_text(json.dumps(manifest, indent=2), encoding='utf8')
print(json.dumps(manifest))
