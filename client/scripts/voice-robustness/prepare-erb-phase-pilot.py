"""Freeze a small phase-information test on unchanged public training sources."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--base', type=Path, required=True)
args = p.parse_args()
root, base = args.output, args.base
old = json.loads((base / 'plan-before-training.json').read_text())
preflight = json.loads((root / 'phase-preflight.json').read_text())
scripts = Path(__file__).parent
assert not (root / 'plan-before-training.json').exists()
assert preflight['samplerSourceSha256'] == sha(scripts / 'erb_expanded_training.py')
assert preflight['sourceSha256'] == sha(scripts / 'check-erb-phase-pilot.py')
assert preflight['frozenBaseUnchanged'] and preflight['trainableParameters'] == 146
for name in ['training-sources.json', 'corpus.json', 'validation-before-training.json', 'corpus-summary.json']:
    shutil.copyfile(base / name, root / name)
names = sorted(set(old['sourceSha256']) | {'erb_phase_context_model.py',
    'test_erb_phase_context.py', 'check-erb-phase-pilot.py', Path(__file__).name,
    'erb_evaluation_contracts.py'})
code = root / 'source'
code.mkdir()
for name in names:
    shutil.copyfile(scripts / name, code / name)
plan = dict(old)
for name in ['parentCheckpoint', 'parentCheckpointSha256', 'parentPlanSha256', 'contextDiagnosisSha256']:
    plan.pop(name, None)
plan.update(seed=2026102454, modelKind='erb-phase-context', phaseAdapterOnly=True,
    initialization='frozen22000base-plus-zero-phase-adapter',
    baseCheckpoint=str(base / 'checkpoint-22000.pt'),
    baseCheckpointSha256=sha(base / 'checkpoint-22000.pt'),
    baseEvaluation=str(base / 'evaluation-22000/evaluation-results.json'),
    baseEvaluationSha256=sha(base / 'evaluation-22000/evaluation-results.json'),
    optimizerSteps=1000, phaseOptimizerUpdates=1000, snapshots=[250, 500, 1000],
    constantLearningRate=.0005,
    optimizer=dict(kind='AdamW', state='new146-parameter optimizer;parent optimizer not reused',
        weightDecay=0, learningRate=.0005, schedule='constant', gradientClip=3),
    sourceSha256={name: sha(code / name) for name in names},
    preflightSha256=sha(root / 'phase-preflight.json'),
    boundary='Controlled new-information pilot. Frozen context-repaired22000base with146new zero-initialized '
        'phase/magnitude-history head parameters;new optimizer. Same29.67h public training corpus and losses. '
        'Six causal fine-bin features: phase step,phase acceleration,and relative magnitude changes. '
        'No raw-waveform branch or added lookahead;no compute-deadline claim. '
        'All120scenes are reused development,not fresh acceptance. Frozen base checked tensor-by-tensor '
        'at every checkpoint;its remaining regressions are retained. No mic,no app change,no deployment.')
save_json(root / 'plan-before-training.json', plan)
print(json.dumps(dict(modelKind=plan['modelKind'], trainableParameters=146,
    optimizerSteps=1000, snapshots=plan['snapshots'], frozenBase='context22000',
    sameTrainingSources=sha(root / 'training-sources.json') == old['trainingSourcesSha256'])), flush=True)
