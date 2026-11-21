"""Posthoc chunk50/100 parity on full listening recordings,without changing outputs."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import torch

p=argparse.ArgumentParser();p.add_argument('root',type=Path);args=p.parse_args();root=args.root
sys.path.insert(0,str(root/'source'))
from erb_expanded_training import compact_history,make_model,save_json,sha
from click_peak_loss import fine_synthesize

plan=json.loads((root/'plan-before-evaluation.json').read_text(encoding='utf-8'))
assert sha(plan['candidateCheckpoint'])==plan['candidateCheckpointSha256']
frames=json.loads((root/'frame-run.json').read_text(encoding='utf-8'))
predictions=json.loads((root/'candidate-prediction-run.json').read_text(encoding='utf-8'))
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
model=make_model(plan).cuda().eval()
model.load_state_dict(torch.load(plan['candidateCheckpoint'],map_location='cpu',weights_only=False)['state'])
rows=[]
with torch.no_grad():
    for ident in plan['listeningIds']:
        raw=next(r for r in frames['rows']if r['id']==ident);old=next(r for r in predictions['rows']if r['id']==ident)
        assert sha(raw['path'])==raw['sha256']and sha(old['path'])==old['sha256']
        x=np.fromfile(raw['path'],dtype='float32').reshape(1,raw['frames'],257,2)
        state=None;parts=[]
        for at in range(0,raw['frames'],100):
            output,state=model(torch.tensor(x[:,at:at+100],device='cuda'),state)
            state=compact_history(state);parts.append(output.cpu())
        new=torch.cat(parts,dim=1)
        previous=torch.from_numpy(np.fromfile(old['path'],dtype='float32').reshape(1,raw['frames'],257,2))
        a=fine_synthesize(previous)[:,304:304+raw['samples']].double()
        b=fine_synthesize(new)[:,304:304+raw['samples']].double()
        delta=a-b
        maximum=float(delta.abs().max());relative=float(torch.sqrt(delta.square().sum()/a.square().sum().clamp_min(1e-30)))
        rows.append(dict(id=ident,fullRecordingSamples=raw['samples'],pcmMaxAbsoluteDifference=maximum,pcmRelativeRmsDifference=relative))
        assert maximum<=plan['streamingParity']['pcmMaxAbsoluteTolerance']
        assert relative<=plan['streamingParity']['pcmRelativeRmsTolerance']
save_json(root/'secondary-streaming-check.json',dict(passed=True,rows=rows,
    sourceSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    boundary='Posthoc chunk-size robustness diagnostic on the four full listening recordings. '
        'The original chunk50outputs and frozen tolerances were not changed. Not bit-exact or real-time certification.'))
print(json.dumps(dict(passed=True,fullRecordings=len(rows),maxPcmDifference=max(r['pcmMaxAbsoluteDifference']for r in rows))),flush=True)
