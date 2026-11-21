"""Freeze full-model loss branches and a final-only new-speaker evaluation."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--parent', type=Path, required=True)
args = p.parse_args()
root, parent = args.output, args.parent
assert not (root / 'full-ab-plan-before-training.json').exists()
old = json.loads((parent / 'plan-before-training.json').read_text())
preflight = json.loads((root / 'full-preflight-v2.json').read_text())
summary = json.loads((root / 'corpus-summary.json').read_text())
scripts = Path(__file__).parent
assert preflight['sourceSha256'] == sha(scripts / 'check-erb-full-training.py')
assert preflight['samplerSourceSha256'] == sha(scripts / 'erb_expanded_training.py')
assert preflight['trainableParameters'] == 1784358
group_one = [r for r in preflight['rows'] if r['physicalTracks'] == 6]
assert max(r['peakAllocatedBytes'] for r in group_one) < 3 * 1024**3
resource = dict(physicalGroups=1, accumulation=4, effectiveTracks=24,
    measuredPhysical6PeakBytes=max(r['peakAllocatedBytes'] for r in group_one),
    measuredPhysical12PeakBytes=max(r['peakAllocatedBytes'] for r in preflight['rows'] if r['physicalTracks']==12),
    reason='Choose6x4instead of the initially proposed12x2 to keep memory headroom. '
           'Both shapes were measured with full backward;effective batch remains24.')
save_json(root / 'resource-choice.json', resource)
assert (root / 'heldout-corpus.json').exists()
for name in ['corpus.json', 'validation-before-training.json']:
    shutil.copyfile(parent / name, root / name)
names = sorted(set(old['sourceSha256']) | {Path(__file__).name,
    'prepare-erb-full-data.py', 'check-erb-full-training.py', 'prepare-erb-heldout-speaker.py',
    'prepare-erb-heldout-grids.mjs', 'test_erb_speaker_sampling.py', 'run-erb-full-ab.py',
    'erb_evaluation_contracts.py', 'test_erb_evaluation_contracts.py',
    'test_erb_event_normalization.py', 'audit-erb-event-loss.py'})
checkpoint = parent / 'checkpoint-1000.pt'
assert sha(checkpoint) == preflight['warmStartCheckpointSha256']
branches = []
for name, loss_kind in [('control', 'speech-scaled'), ('noise-normalized', 'noise-normalized')]:
    branch = root / name
    branch.mkdir()
    for filename in ['training-sources.json', 'corpus.json', 'validation-before-training.json', 'corpus-summary.json']:
        shutil.copyfile(root / filename, branch / filename)
    code = branch / 'source'
    code.mkdir()
    for filename in names:
        shutil.copyfile(scripts / filename, code / filename)
    plan = dict(old)
    for key in ['parentCheckpoint', 'parentCheckpointSha256', 'parentPlanSha256',
                'baseCheckpoint', 'baseCheckpointSha256', 'baseEvaluation', 'baseEvaluationSha256',
                'commonStartEvaluation', 'commonStartEvaluationSha256']:
        plan.pop(key, None)
    plan.update(seed=2026102460, modelKind='erb-phase-context', phaseAdapterOnly=False,
        initialization='warm-start-all-tensors-fresh-full-optimizer',
        warmStartCheckpoint=str(checkpoint), warmStartCheckpointSha256=sha(checkpoint),
        optimizerSteps=2000, phaseOptimizerUpdates=2000, snapshots=[500, 1000, 2000],
        physicalGroups=1, accumulation=4, effectiveTracksPerUpdate=24,
        independentMixturesPerUpdate=16, speakerSampling='sqrt-duration',
        noisePeakRangeDbfs=[-54, -18], constantLearningRate=.00002, eventLossKind=loss_kind,
        optimizer=dict(kind='AdamW', state='fresh full-model optimizer,same initialization in both branches',
            weightDecay=0, learningRate=.00002, schedule='constant', gradientClip=3),
        sourceSha256={filename: sha(code / filename) for filename in names},
        trainingSourcesSha256=sha(root / 'training-sources.json'), corpusSummary=summary,
        preflightSha256=sha(root / 'full-preflight-v2.json'), resourceChoiceSha256=sha(root / 'resource-choice.json'),
        evaluationCorpusSha256=sha(root / 'corpus.json'),
        frozenValidationSha256=sha(root / 'validation-before-training.json'),
        heldoutCorpus=str(root / 'heldout-corpus.json'), heldoutCorpusSha256=sha(root / 'heldout-corpus.json'),
        heldoutFinalTrainingMarkers=[str(root / n / 'training-result.json')
                                     for n in ['control','noise-normalized']],
        neuralStateStressSeconds=30,
        comparisonEvaluation=str(parent / 'evaluation-1000/evaluation-results.json'),
        comparisonEvaluationSha256=sha(parent / 'evaluation-1000/evaluation-results.json'),
        boundary='Matched full-network fine-tuning,all1,784,358parameters active. '
            'Identical warm-start weights,fresh AdamW,seed,sampler and context policy across branches; '
            'only event loss differs.81.38h/80published speakers,Hi-Fi books require>=16kHz published bandwidth; '
            '44.1kHz is resampled,not native48kHz. Speaker sampling uses sqrt duration,Hi-Fi share~17.46%. '
            'Routine120cases are reused development. Extra24cases from one excluded speaker9017 '
            'are evaluated only after BOTH final candidates are fixed. Original shipping-model exposure unknown. '
            'No new-device or physical-call certification,no microphone,no app change,no acceptance.')
    save_json(branch / 'plan-before-training.json', plan)
    branches.append(dict(name=name, root=str(branch), planSha256=sha(branch / 'plan-before-training.json')))
protocol = dict(branches=branches, optimizerUpdatesEach=2000, trainableParameters=1784358,
    warmStartCheckpointSha256=sha(checkpoint), fullDataSha256=sha(root / 'training-sources.json'),
    heldoutCorpusSha256=sha(root / 'heldout-corpus.json'),
    heldoutPolicy='Only after both final training runs and development evaluations;one new published speaker.',
    neuralStateStressSeconds=30,
    resourceChoice=resource, independentDataRngMatchedByDesign=True,
    finalSamplerEqualityRequired=True, acceptedImprovement=False, sourceSha256=sha(Path(__file__)))
save_json(root / 'full-ab-plan-before-training.json', protocol)
shutil.copyfile(scripts / 'run-erb-full-ab.py', root / 'run-erb-full-ab.py')
print(json.dumps(dict(updatesEach=2000, trainableParameters=1784358, speechHours=summary['speechHours'],
    physicalTracks=6, accumulation=4, heldoutSpeaker='9017', branches=branches)), flush=True)
