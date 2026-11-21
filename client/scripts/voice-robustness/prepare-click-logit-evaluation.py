"""Freeze unchanged gates, then identify the fixed final model before any inference."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('phase', choices=['protocol', 'inference'])
p.add_argument('--root', required=True)
p.add_argument('--candidate', default='quiet-logit1200')
a = p.parse_args()
repo = Path(__file__).resolve().parents[3]
root = Path(a.root).resolve()
load = lambda path: json.loads(path.read_text(encoding='utf-8'))
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
reference = repo / 'output/voice-quiet-click-repair-20261021/development/click'
protocol_path = root / 'evaluation-protocol.json'
if a.phase == 'protocol':
    assert root.exists() and not protocol_path.exists()
    prior = load(repo / 'output/voice-click-foreground-20261021/evaluation-before-inference.json')
    manifest = load(reference / 'cases.json')
    assert all(next(c for c in manifest['cases'] if c['id'] == ident) for ident in ['p268-mouse0-a18', 'clean-p233-a18'])
    protocol = {
        'candidateName': a.candidate, 'finalStepOnly': 1200,
        'referenceCorpus': str(reference), 'corpusSha256': sha(reference / 'cases.json'),
        'pauseWindows': prior['pauseWindows'], 'gates': prior['gates'],
        'initialScreenIds': ['p268-mouse0-a18', 'clean-p233-a18'],
        'escalationRule': 'If the hard quiet pause gain is below 6 dB OR clean-p233-a18 whole-speech error regresses by over 0.2 dB, reject this fixed final model without spending inference on the remaining development cases. Otherwise run all38 unchanged cases and unchanged gates. No threshold relaxation, private waveform tuning or reserve use.',
        'boundary': 'Known reused DEVELOPMENT only. Existing strict quality gates and recorded user acceptance remain separate; no promotion, reserve/device/call/AEC claim.',
    }
    protocol_path.write_text(json.dumps(protocol, indent=2), encoding='utf-8')
    print(json.dumps(protocol, indent=2))
else:
    protocol = load(protocol_path)
    assert not (root / 'evaluation-before-inference.json').exists()
    model = root / 'encoder-1200.onnx'
    selection = load(root / 'selection.json')
    assert selection['snapshots'] == [1200] and selection['logitLoss']
    checked = load(root / 'model-checks.json')['candidates']
    assert len(checked) == 1 and checked[0]['step'] == 1200
    assert checked[0]['onnxSha256'] == sha(model)
    assert checked[0]['futureDoesNotChangePrefix'] and checked[0]['frozenWeightsExact']
    assert sha(reference / 'cases.json') == protocol['corpusSha256']
    corpus = root / 'development/click'
    corpus.mkdir(parents=True)
    shutil.copyfile(reference / 'cases.json', corpus / 'cases.json')
    result = {**protocol, 'protocolSha256': sha(protocol_path),
              'candidateSha256': sha(model), 'candidateModel': str(model),
              'corpus': str(corpus), 'selectionSha256': sha(root / 'selection.json'),
              'modelChecksSha256': sha(root / 'model-checks.json'),
              'comparison': 'fixed human-listened repair1600; same old comfort policy, model+guard only'}
    (root / 'evaluation-before-inference.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps({'candidateSha256': result['candidateSha256'], 'corpus': str(corpus)}))
