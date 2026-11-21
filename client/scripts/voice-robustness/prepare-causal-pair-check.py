"""Adversarial complete futures, evaluated by the frozen independent envelope."""
import hashlib
import json
from pathlib import Path
import numpy as np

base = Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root = base / 'voice-click-causal-pair-20261022'
root.mkdir()
oracle = base / 'voice-click-silero-default05-20261022/gain-envelope.py'
ns = {'np': np}
exec(compile(oracle.read_text(encoding='utf-8'), str(oracle), 'exec'), ns)
cases = []
for bits in range(256):
    prefix = 40 if bits % 2 else 0
    nn = [0.] * prefix + [.1 if bits >> i & 1 else .099 for i in range(8)] + [0.] * 8
    vad = [0.] * 32
    cases.append(dict(id=f'nn-{bits}', nn=nn, vad=vad,
                      prefixes=[[prefix+i, len(vad)-1] for i in range(8)]))
for bits in range(64):
    nn = [0.] * 64
    vad = [.5 if bits >> i & 1 else .499 for i in range(6)] + [0.] * 6
    cases.append(dict(id=f'vad-{bits}', nn=nn, vad=vad,
                      prefixes=[[len(nn)-1, i] for i in range(6)]))
for case in cases:
    n = max(len(case['nn'])*480, len(case['vad'])*1536)
    expected = ns['gain_envelope'](n, case['vad'], case['nn'])
    path = root / (case['id'] + '.f64')
    path.write_bytes(np.asarray(expected, dtype='<f8').tobytes())
    case['expected'] = str(path)
    case['expectedSha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
(root / 'oracle-fixtures.json').write_text(json.dumps(dict(
    cases=cases, oracleSha256=hashlib.sha256(oracle.read_bytes()).hexdigest(),
    scope='Exhaustive 8-frame binary NN futures and 6-frame VAD futures, including '
          'exact positive thresholds, startup and long negative history. No audio targets or tuning.')))
print(json.dumps(dict(cases=len(cases), root=str(root))))
