"""Two predeclared stop checks, not a substitute for the full quality gates."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import soundfile as sf

p = argparse.ArgumentParser()
p.add_argument('--root', required=True)
a = p.parse_args()
root = Path(a.root).resolve()
load = lambda path: json.loads(path.read_text(encoding='utf-8'))
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
db = lambda x: float(20 * np.log10(max(float(x), 1e-20)))
plan = load(root / 'evaluation-before-inference.json')
assert plan['protocolSha256'] == sha(root / 'evaluation-protocol.json')
corpus = Path(plan['corpus'])
reference = Path(plan['referenceCorpus'])
manifest = load(corpus / 'cases.json')
name = plan['candidateName']
runs = {branch: load(folder / branch / 'run.json')
        for branch, folder in [('quiet-repair1600', reference), (name, corpus)]}
assert runs[name]['modelSha256'] == plan['candidateSha256']
assert all(run['corpusSha256'] == plan['corpusSha256'] and run['profile'] == 'protect12-bounded-v1' for run in runs.values())


def read(path):
    x, rate = sf.read(path, dtype='float64')
    assert rate == 48000 and np.isfinite(x).all()
    return x


rows = []
for ident in plan['initialScreenIds']:
    case = next(c for c in manifest['cases'] if c['id'] == ident)
    outputs = {}
    for branch, folder in [('quiet-repair1600', reference), (name, corpus)]:
        path = folder / branch / (ident + '.wav')
        record = next(r for r in runs[branch]['rows'] if r['id'] == ident)
        assert record['sha256'] == sha(path) and record['inputSha256'] == sha(Path(case['input']))
        outputs[branch] = read(path)
    if ident == plan['gates']['hardQuietScene']:
        sl = slice(48000, 144000)
        levels = {branch: db(np.max(abs(x[sl]))) for branch, x in outputs.items()}
        hard_gain = levels['quiet-repair1600'] - levels[name]
        rows.append({'id': ident, 'pausePeakDbfs': levels, 'peakImprovementDb': hard_gain})
    else:
        target = read(Path(case['target']))
        sl = slice(144000, 336000)
        errors = {branch: db(np.sqrt(np.mean((x[sl] - target[sl]) ** 2))) for branch, x in outputs.items()}
        clean_gain = errors['quiet-repair1600'] - errors[name]
        rows.append({'id': ident, 'speechErrorDbfs': errors, 'errorImprovementDb': clean_gain})
passed = hard_gain >= plan['gates']['hardQuietPausePeakImprovementMinDb'] and clean_gain >= -plan['gates']['quietCleanWholeErrorRegressionMaxDb']
result = {'initialScreenPassed': passed, 'runAll38': passed, 'rows': rows,
          'scorerSha256': sha(Path(__file__)), 'evaluationSha256': sha(root / 'evaluation-before-inference.json'),
          'candidateRunSha256': sha(corpus / name / 'run.json'),
          'scope': 'Predeclared early stop on known development. A pass still requires full gates and independent validation; no private speech/reserve use or quality acceptance.'}
(root / 'initial-screen.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result, indent=2))
