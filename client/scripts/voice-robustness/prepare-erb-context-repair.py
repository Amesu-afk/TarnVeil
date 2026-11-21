"""Freeze a short same-data context repair, retaining the completed optimizer."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--study', type=Path, required=True)
p.add_argument('--diagnostic', type=Path, required=True)
args = p.parse_args()
root, study = args.output, args.study
assert not (root / 'plan-before-training.json').exists()
old = json.loads((study / 'plan-before-training.json').read_text())
preflight = json.loads((root / 'context-preflight.json').read_text())
scripts = Path(__file__).parent
assert preflight['samplerSourceSha256'] == sha(scripts / 'erb_expanded_training.py')
assert preflight['sourceSha256'] == sha(scripts / 'check-erb-context-repair.py')
checkpoint = study / 'checkpoint-20000.pt'
assert preflight['parentCheckpointSha256'] == sha(checkpoint)
for name in ['training-sources.json', 'corpus.json', 'validation-before-training.json', 'corpus-summary.json']:
    shutil.copyfile(study / name, root / name)
names = sorted(set(old['sourceSha256']) | {Path(__file__).name,
    'check-erb-context-repair.py', 'test_erb_context_training.py', 'erb_evaluation_contracts.py'})
code = root / 'source'
code.mkdir()
for name in names:
    shutil.copyfile(scripts / name, code / name)
plan = dict(old, seed=2026102452, initialization='parent-full-checkpoint',
    lineageInitialization='from-scratch', parentPlanSha256=sha(study / 'plan-before-training.json'),
    parentCheckpoint=str(checkpoint), parentCheckpointSha256=sha(checkpoint),
    optimizerSteps=22000, phaseOptimizerUpdates=2000, snapshots=[20500, 21000, 22000],
    contextTraining=True, constantLearningRate=.00002,
    optimizer=dict(kind='AdamW', state='restored from parent20000', weightDecay=0,
        learningRate=.00002, schedule='constant', gradientClip=3),
    contextDistribution='20%cold/40%zero/20%noise/20%previous independent speech-noise batch. '
        'Non-cold pre-roll length is uniform10..1200fine frames (0.05..6seconds), deterministic per update/microbatch. '
        'Noise pre-roll peak uniform-70..-42dBFS. Speech pre-roll uses up to4s of actual previous batch, '
        'with earlier zeros for longer context. All recurrent/feature/conv states warmed without gradients. '
        'Full STFT and overlap-add include history; backpropagation and unchanged supervised losses use current4s.',
    sourceSha256={name: sha(code / name) for name in names},
    preflightSha256=sha(root / 'context-preflight.json'),
    contextDiagnosisSha256=sha(args.diagnostic / 'diagnostic-results.json'),
    boundary='Short same-data context-distribution repair after completed20000failed quality gates. '
        'Retain parent model/optimizer/RNG; no architecture or supervised loss-coefficient changes. '
        'Training corpus remains29.67h VCTK; prepared86.77h pool is not used yet. '
        'All120evaluation scenes are reused development after the observed failure and diagnostics. '
        'No VAD/reset heuristic in inference,no mic,no app model change,no deployment or acceptance.')
save_json(root / 'plan-before-training.json', plan)
save_json(root / 'repair-initialization.json', dict(parentCheckpoint=str(checkpoint),
    parentSha256=sha(checkpoint), startingOptimizerStep=20000, targetOptimizerStep=22000,
    phaseOptimizerUpdates=2000, preRollChangesTrainingDistribution=True,
    sameTrainingSources=sha(root / 'training-sources.json') == old['trainingSourcesSha256'],
    sameArchitecture=True, sameLossCoefficients=True, optimizerRetained=True))
print(json.dumps(dict(start=20000, target=22000, updates=2000,
    snapshots=plan['snapshots'], learningRate=.00002, datasetUnchanged=True)), flush=True)
