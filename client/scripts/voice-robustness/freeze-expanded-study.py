"""Pin the data, objective, update budget, compute choice and evaluation code."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('output', type=Path)
p.add_argument('--previous', type=Path, required=True)
args = p.parse_args()
root = args.output
assert not (root / 'plan-before-training.json').exists()
scripts = Path(__file__).parent
preflight = json.loads((root / 'expanded-preflight.json').read_text())
assert preflight['sourceSha256'] == sha(scripts / 'check-expanded-training.py')
previous = json.loads((args.previous / 'plan-before-training.json').read_text())
names = ['erb_expanded_training.py', 'erb_core_model.py', 'erb_banded_crn.py',
    'erb_recipe_losses.py', 'click_peak_loss.py', 'check-expanded-training.py',
    'prepare-expanded-local-corpus.py', 'prepare-expanded-validation.py',
    'voice_source_contract.py', 'voice_training_cases.py', Path(__file__).name,
    'evaluate-expanded-checkpoint.py', 'run-expanded-study.py', 'erb_evaluation_contracts.py']
code = root / 'source'
code.mkdir()
for name in names:
    shutil.copyfile(scripts / name, code / name)
plan = dict(seed=2026102443, optimizerSteps=20000,
    physicalGroups=preflight['selectedPhysicalGroups'],
    accumulation=preflight['selectedAccumulation'], effectiveTracksPerUpdate=24,
    independentMixturesPerUpdate=16, segmentSeconds=4,
    precision=preflight['selectedPrecision'], initialization='from-scratch',
    snapshots=[1000, 4000, 8000, 12000, 20000],
    optimizer=dict(kind='AdamW', weightDecay=0, peakLearningRate=.0003,
        finalLearningRate=.00002, warmupOptimizerSteps=500, gradientClip=3),
    objective='SI-SDR+asymmetric compressed spectrum5+0.5noise energy+0.1speech level'
        '+0.25log1p absolute waveform NMSE+0.25known-noise event-window waveform ratio. '
        'Event labels exist in training only, never supplied to inference.',
    sampling='45%mouse/40%keyboard/15%general, balanced by recording family and speaker. '
        'Half quiet voices. Half absolute noise levels, half voice-relative levels. '
        '75%target-domain noise peaks anchored to active speech. Short same-speaker '
        'utterances may be joined with50-250ms gaps; joins counted separately.',
    sourceSha256={name: sha(code / name) for name in names},
    trainingSourcesSha256=sha(root / 'training-sources.json'),
    frozenValidationSha256=sha(root / 'validation-before-training.json'),
    preflightSha256=sha(root / 'expanded-preflight.json'),
    corpusSummary=json.loads((root / 'corpus-summary.json').read_text()),
    dspSha256=previous['dspSha256'], guardSha256=previous['guardSha256'],
    baselineModelSha256=previous['baselineModelSha256'],
    metricSource=str(args.previous.parent / 'voice-erb-banded-crn-20261024/score-erb-banded-crn.py'),
    metricSourceSha256=sha(args.previous.parent / 'voice-erb-banded-crn-20261024/score-erb-banded-crn.py'),
    renderSource=str(scripts / 'render-erb-core-recipe.mjs'),
    renderSourceSha256=sha(scripts / 'render-erb-core-recipe.mjs'),
    boundary='New from-scratch model on the frozen expanded local public corpus. '
        'Hi-Fi TTS download is a separate future stage and never silently appended to this manifest. '
        '120cases:96reused development plus24new-keyboard-source cases, all become development '
        'after their first checkpoint evaluation. No fresh-speaker/device acceptance. '
        'No private recordings, microphone, shipping-model changes, deployment or promotion.')
assert plan['physicalGroups'] * plan['accumulation'] == 4
save_json(root / 'plan-before-training.json', plan)
print(json.dumps(dict(optimizerSteps=plan['optimizerSteps'],
    physicalTracks=6 * plan['physicalGroups'], accumulation=plan['accumulation'],
    effectiveTracks=24, independentMixtures=16, segmentSeconds=4,
    initialization='from-scratch')), flush=True)
