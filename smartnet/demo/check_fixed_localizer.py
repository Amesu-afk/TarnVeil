"""Prove optimization changes only the final correction output."""
import json
import argparse
import sys
import torch
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--project-root', required=True)
args = parser.parse_args()
sys.path.insert(0, args.project_root)
from time_refiner_model import freeze_localizer_train_correction_head


class Probe(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.localized_gate = True
        self.refiner = torch.nn.Sequential(torch.nn.Conv1d(4, 8, 3), torch.nn.SiLU(), torch.nn.Conv1d(8, 2, 3))


torch.manual_seed(20261113)
model = Probe()
before = {k: v.clone() for k, v in model.state_dict().items()}
freeze_localizer_train_correction_head(model)
optimizer = torch.optim.AdamW(model.parameters(), lr=.01, weight_decay=0)
for _ in range(3):
    output = model.refiner(torch.randn(2, 4, 32))
    loss = (output[:, 1]*torch.sigmoid(output[:, 0])).square().mean()
    optimizer.zero_grad(set_to_none=True)
    loss.backward()
    optimizer.step()
after = model.state_dict()
assert torch.equal(before['refiner.0.weight'], after['refiner.0.weight'])
assert torch.equal(before['refiner.0.bias'], after['refiner.0.bias'])
for name in ['refiner.2.weight', 'refiner.2.bias']:
    assert torch.equal(before[name][0], after[name][0])
    assert not torch.equal(before[name][1], after[name][1])
print(json.dumps({'passed': True, 'featuresFrozen': True, 'detectorOutputFrozen': True,
                  'correctionOutputLearns': True, 'boundary': 'Optimization check, not quality evidence'}))
