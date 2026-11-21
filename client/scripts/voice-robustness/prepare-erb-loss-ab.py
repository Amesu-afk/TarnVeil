"""Pin matched loss branches from the same phase-head checkpoint and RNG."""
import argparse
import json
from pathlib import Path
import shutil

import numpy as np
import torch

from erb_expanded_training import Sampler, make_model, objective, save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--parent', type=Path, required=True)
p.add_argument('--audit', type=Path, required=True)
args = p.parse_args()
root, parent = args.output, args.parent
root.mkdir(exist_ok=False)
old = json.loads((parent / 'plan-before-training.json').read_text())
assert json.loads((parent / 'study-status.json').read_text())['complete']
checkpoint = parent / 'checkpoint-1000.pt'
state = torch.load(checkpoint, map_location='cpu', weights_only=False)
assert state['step'] == 1000 and state['planSha256'] == sha(parent / 'plan-before-training.json')
torch.set_num_threads(2)
torch.manual_seed(old['seed'])
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False
model = make_model(old).cuda().train()
model.load_state_dict(state['state'])
sources = json.loads((parent / 'training-sources.json').read_text())
sampler = Sampler(sources, old['seed'], 4)
sampler.restore(state['sampler'])
batch = sampler.batch(2)
context = dict(samples=144000, kind='zero')
preflight = []
for kind in ['speech-scaled', 'noise-normalized']:
    model.zero_grad(set_to_none=True)
    loss, parts = objective(model, batch, torch.device('cuda'), context=context, event_loss_kind=kind)
    loss.backward()
    assert torch.isfinite(loss)
    assert all(torch.isfinite(v.grad).all() for v in model.parameters() if v.grad is not None)
    assert all(v.grad is None for v in model.parameters() if not v.requires_grad)
    norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 3)
    preflight.append(dict(kind=kind, loss=float(loss.detach()), eventLoss=float(parts[-1]),
                          gradientNormBeforeClip=float(norm), finite=True))
save_json(root / 'loss-preflight.json', dict(rows=preflight, optimizerUpdates=0,
    parentCheckpointSha256=sha(checkpoint), sourceSha256=sha(Path(__file__))))
scripts = Path(__file__).parent
names = sorted(set(old['sourceSha256']) | {Path(__file__).name,
    'test_erb_event_normalization.py', 'audit-erb-event-loss.py', 'run-erb-loss-ab.py',
    'erb_evaluation_contracts.py'})
branches = []
for label, kind in [('control', 'speech-scaled'), ('noise-normalized', 'noise-normalized')]:
    branch = root / label
    branch.mkdir()
    for name in ['training-sources.json', 'corpus.json', 'validation-before-training.json', 'corpus-summary.json']:
        shutil.copyfile(parent / name, branch / name)
    code = branch / 'source'
    code.mkdir()
    for name in names:
        shutil.copyfile(scripts / name, code / name)
    plan = dict(old, initialization='same-phase1000-full-checkpoint',
        parentCheckpoint=str(checkpoint), parentCheckpointSha256=sha(checkpoint),
        parentPlanSha256=sha(parent / 'plan-before-training.json'),
        optimizerSteps=2000, phaseOptimizerUpdates=1000, snapshots=[1250, 1500, 2000],
        constantLearningRate=.0001, eventLossKind=kind,
        optimizer=dict(kind='AdamW', state='identical restored phase146 optimizer from1000',
            weightDecay=0, learningRate=.0001, schedule='constant', gradientClip=3),
        sourceSha256={name: sha(code / name) for name in names},
        preflightSha256=sha(root / 'loss-preflight.json'),
        commonStartEvaluation=str(parent / 'evaluation-1000/evaluation-results.json'),
        commonStartEvaluationSha256=sha(parent / 'evaluation-1000/evaluation-results.json'),
        eventLossAuditSha256=sha(args.audit / 'loss-audit.json'),
        boundary='Matched loss A/B. Both branches restore identical phase1000weights,Adam state,sampler '
            'and RNG. Same seed,context sequence,sources,LR1e-4 and1000further updates. '
            'Only event term differs: original squared error/(noise energy+0.1speech energy) '
            'versus log1p(squared error/noise energy). Other losses and coefficients unchanged. '
            'Only146phase parameters train;context22000base remains frozen. '
            'Training-loss values across branches have different units and are not quality comparisons. '
            'All120scenes reused development,no fresh acceptance,no app change,no microphone.')
    save_json(branch / 'plan-before-training.json', plan)
    branches.append(dict(name=label, root=str(branch), eventLossKind=kind,
                         planSha256=sha(branch / 'plan-before-training.json')))
protocol = dict(branches=branches, parentCheckpointSha256=sha(checkpoint),
    sharedSeed=old['seed'], sourceListsIdentical=True, sourceIndicesIdentical=True,
    commonOptimizerAndSamplerRestored=True, onlyScientificDifference='eventLossKind',
    pairedEvaluationUsesSameCases=True, sequentialGpuRuns=True,
    inputRngEqualityCheckedAfterBothRuns=True, acceptedImprovement=False,
    sourceSha256=sha(Path(__file__)))
save_json(root / 'ab-plan-before-training.json', protocol)
for name in ['run-erb-loss-ab.py', Path(__file__).name]:
    shutil.copyfile(scripts / name, root / name)
print(json.dumps(dict(branches=branches, updatesEach=1000, trainableParameters=146,
    commonLearningRate=.0001, preflight=preflight)), flush=True)
