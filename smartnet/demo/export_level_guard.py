"""Export single-network, held-level guards using a preserved checkpoint."""
import argparse
import json
from pathlib import Path
import sys
import torch
import onnx

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
parser.add_argument('--checkpoint', required=True)
parser.add_argument('--output', required=True)
parser.add_argument('--targets', nargs='+', type=float, default=[.04, .08, .125, .25, .5])
args = parser.parse_args()
sys.path.insert(0, str(Path(args.project_root).resolve()))
from smartnet.model import SmartNetConfig
from smartnet.export_onnx import SubframeExport
from quiet_input_model import LevelConditionedSmartNet, apply_feature_config

torch.set_num_threads(2)
out = Path(args.output).resolve()
out.mkdir(parents=True, exist_ok=True)
parent = torch.load(args.checkpoint, map_location='cpu', weights_only=True)
rows = []
for target in args.targets:
    model = LevelConditionedSmartNet(SmartNetConfig(**parent['model_config'])).eval()
    model.load_state_dict(parent['model'])
    candidate = {**parent, 'conditioning': 'held-level',
                 'feature_gain': {'target': target, 'max': 32.},
                 'parent': args.checkpoint, 'production_candidate': False,
                 'profile': 'level-guard-frozen-weights'}
    apply_feature_config(model, candidate)
    name = 'guard-' + str(target).replace('.', '_')
    torch.save(candidate, out / (name + '.pt'))
    h, p = model.initial_state(1)
    torch.onnx.export(SubframeExport(model, None),
        (torch.randn(1, 1, 513, 2), h, p, torch.randn(1, 1, 2, 257, 2)),
        str(out / (name + '.onnx')),
        input_names=['spectrum', 'hidden', 'previous_log_magnitude', 'fine_spectrum'],
        output_names=['enhanced', 'hidden_out', 'log_magnitude_out', 'auxiliary_logits'],
        opset_version=18, dynamo=False)
    onnx.checker.check_model(onnx.load(out / (name + '.onnx')))
    rows.append({'name': name, 'featureTarget': target, 'trainedWeightsChanged': False})
(out / 'exported.json').write_text(json.dumps({'rows': rows, 'singleNetwork': True,
    'boundary': 'Export only; no runtime or quality acceptance'}, indent=2), encoding='utf8')
print(json.dumps(rows))
