"""Compare actual checkpoint tensors against the frozen V5 core."""
import argparse
import json
from pathlib import Path
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--base', required=True)
parser.add_argument('--checkpoint', action='append', required=True)
parser.add_argument('--output', required=True)
args = parser.parse_args()
base = torch.load(args.base, map_location='cpu', weights_only=True)['model']
rows = []
for path in args.checkpoint:
    checkpoint = torch.load(path, map_location='cpu', weights_only=True)['model']
    changed = [key for key, value in base.items() if key not in checkpoint or not torch.equal(value, checkpoint[key])]
    if changed:
        raise RuntimeError(f'Frozen core differs: {path}: {changed}')
    rows.append({'checkpoint': str(Path(path).resolve()), 'coreTensorCount': len(base), 'allCoreTensorsIdentical': True})
result = {'passed': True, 'rows': rows, 'boundary': 'Tensor preservation, not perceptual-quality evidence'}
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
