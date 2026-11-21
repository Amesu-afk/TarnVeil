"""Explicit data-quality revision retaining the parent's optimizer checkpoint."""
import argparse
import json
from pathlib import Path
import shutil

from erb_expanded_training import save_json, sha

p = argparse.ArgumentParser()
p.add_argument('mode', choices=['prepare', 'freeze'])
p.add_argument('output', type=Path)
p.add_argument('--parent', type=Path, required=True)
args = p.parse_args()
root, parent = args.output, args.parent
old = json.loads((parent / 'plan-before-training.json').read_text())
checkpoint = parent / 'checkpoint-1000.pt'
assert checkpoint.is_file()
audit_path = parent / 'full-content-audit.json'
audit = json.loads(audit_path.read_text())
assert audit['complete'] and audit['sourceManifestSha256'] == old['trainingSourcesSha256']
scripts = Path(__file__).parent
if args.mode == 'prepare':
    root.mkdir(exist_ok=False)
    sources = json.loads((parent / 'training-sources.json').read_text())
    disabled = sorted({r['sha256'] for r in audit['excluded']})
    assert disabled and all(r['reason'] == 'silent-source' for r in audit['excluded'])
    sources.update(disabledSha256=disabled, contentAuditSha256=sha(audit_path),
        contentAuditPath=str(audit_path))
    save_json(root / 'training-sources.json', sources)
    for name in ['corpus.json', 'validation-before-training.json']:
        shutil.copyfile(parent / name, root / name)
    summary = json.loads((parent / 'corpus-summary.json').read_text())
    active = [r for r in sources['noise'] if r['sha256'] not in disabled]
    summary.update(noiseFiles=len(active), manifestNoiseRows=len(sources['noise']),
        noiseFamilies=len({r['family'] for r in active}), silentSourcesExcluded=len(disabled),
        fullContentDecodeAuditFiles=audit['decodedFiles'],
        sha256=sha(root / 'training-sources.json'),
        noiseByKind={k: dict(files=sum(r['kind'] == k for r in active),
            families=len({r['family'] for r in active if r['kind'] == k}),
            hours=sum(r['seconds'] for r in active if r['kind'] == k) / 3600)
            for k in ['mouse', 'keyboard', 'general']})
    save_json(root / 'corpus-summary.json', summary)
    save_json(root / 'data-quality-revision.json', dict(parent=str(parent),
        parentPlanSha256=sha(parent / 'plan-before-training.json'),
        parentCheckpoint=str(checkpoint), parentCheckpointSha256=sha(checkpoint),
        excluded=audit['excluded'], sourceRowsAndIndicesPreserved=True,
        note='Two exactly silent door clips disabled after full39690-file decode. '
            'Parent failed after1350logged steps; restart from saved1000optimizer boundary. '
            'Preserve optimizer and RNG state, but changed sampling is an explicit fork,not exact replay. '
            'Parent manifests,failed logs,weights,development results and all audio originals preserved.'))
    print(json.dumps(dict(stage='quality-revision-prepared', excluded=len(disabled),
        noiseFiles=len(active), fullDecoded=audit['decodedFiles'])), flush=True)
else:
    assert not (root / 'plan-before-training.json').exists()
    preflight = json.loads((root / 'expanded-preflight.json').read_text())
    assert preflight['sourceSha256'] == sha(scripts / 'check-expanded-training.py')
    assert preflight['samplerRestartExact'] and preflight['optimizerRestartMaxParameterDifference'] < 1e-7
    code = root / 'source'
    code.mkdir()
    names = sorted(set(old['sourceSha256']) | {Path(__file__).name, 'audit-expanded-audio-content.py',
        'erb_evaluation_contracts.py'})
    for name in names:
        shutil.copyfile(scripts / name, code / name)
    plan = dict(old, snapshots=[4000, 8000, 12000, 20000],
        initialization='parent-full-checkpoint', lineageInitialization=old['initialization'],
        sourceSha256={name: sha(code / name) for name in names},
        parentPlanSha256=sha(parent / 'plan-before-training.json'),
        parentCheckpoint=str(checkpoint), parentCheckpointSha256=sha(checkpoint),
        trainingSourcesSha256=sha(root / 'training-sources.json'),
        preflightSha256=sha(root / 'expanded-preflight.json'),
        corpusSummary=json.loads((root / 'corpus-summary.json').read_text()),
        boundary=old['boundary'] + ' Explicit quality revision after two exactly silent door clips '
            'were found by full decode. Resume model/optimizer/RNG from1000,but sampling changes '
            'are a fork,not exact replay. Parent1000development remains failed and source-exposed.')
    save_json(root / 'plan-before-training.json', plan)
    print(json.dumps(dict(stage='quality-revision-frozen', parentOptimizerStep=1000,
        targetOptimizerStep=20000, physicalTracks=12, accumulation=2)), flush=True)
