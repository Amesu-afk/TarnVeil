"""Verify the frozen V5 core and independently trained detector tensors."""
import argparse
import json
from pathlib import Path
import sys
import torch

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--base', required=True)
parser.add_argument('--detector', required=True)
parser.add_argument('--candidate')
parser.add_argument('--project-root')
parser.add_argument('--output', required=True)
args = parser.parse_args()
base = torch.load(args.base, map_location='cpu', weights_only=True)['model']
detector = torch.load(args.detector, map_location='cpu', weights_only=True)['model']
core_equal = all(torch.equal(value, detector[key]) for key, value in base.items())
assert core_equal
head_keys = ['refiner.4.weight', 'refiner.4.bias']
assert all(torch.count_nonzero(detector[key][1]) == 0 for key in head_keys)
result = {'passed': True, 'baseTensorCount': len(base), 'pretrainedDetectorCoreUnchanged': core_equal,
          'pretrainingCorrectionOutputExactlyZero': True}
if args.candidate:
    candidate_checkpoint = torch.load(args.candidate, map_location='cpu', weights_only=True)
    candidate = candidate_checkpoint['model']
    assert all(torch.equal(value, candidate[key]) for key, value in base.items())
    if (candidate_checkpoint.get('time_refiner') or {}).get('independent_detector'):
        if not args.project_root:
            parser.error('Independent branch audit requires --project-root')
        sys.path.insert(0, args.project_root)
        from time_refiner_model import split_pretrained_localizer
        expected = split_pretrained_localizer(detector)
        assert candidate.keys() == expected.keys()
        fixed = {k: v for k, v in expected.items() if not k.startswith('refiner.')}
        assert all(torch.equal(v, candidate[k]) for k, v in fixed.items())
        assert any(not torch.equal(v, candidate[k]) for k, v in expected.items() if k.startswith('refiner.'))
        result.update({'candidateCoreUnchanged': True, 'detectorFeaturesAndOutputUnchanged': True,
                       'fixedWholeTensors': len(fixed), 'onlyCorrectionNetworkChanged': True})
    else:
        assert candidate.keys() == detector.keys()
        fixed_count = 0
        for key, value in detector.items():
            if key in head_keys:
                assert torch.equal(value[0], candidate[key][0])
            else:
                assert torch.equal(value, candidate[key])
                fixed_count += 1
        changed = any(not torch.equal(detector[key][1], candidate[key][1]) for key in head_keys)
        assert changed
        result.update({'candidateCoreUnchanged': True, 'detectorFeaturesAndOutputUnchanged': True,
                       'fixedWholeTensors': fixed_count, 'onlyCorrectionOutputChanged': True})
result['boundary'] = 'Tensor integrity; not audible or independent-device validation'
Path(args.output).write_text(json.dumps(result, indent=2), encoding='utf8')
print(json.dumps(result))
