"""Inspect strict zero-residual startup failure before any optimizer step."""
import ast,hashlib,json,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
repo=Path('D:/RuDiscord_test');base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-conditioned-residual-20261023'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();load=lambda p:json.loads(p.read_text(encoding='utf-8'))
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',map_location='cpu',weights_only=True)
teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).eval().cuda();teacher.load_state_dict(checkpoint['model'])
sources=load(base/'voice-overlap-general-20261022/input-sources.json');rng=np.random.default_rng(2026102314)
source=base/'voice-overlap-decoder-20261022/train-overlap-decoder.py';tree=ast.parse(source.read_text(encoding='utf-8'))
exec(compile(ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name in {'read','excerpt','batch'}],type_ignores=[]),str(source),'exec'),globals())
speech=[read(r)for r in sources['speech']];noises=[read(r)[:480000]for r in sources['noise']];mouse=[i for i,r in enumerate(sources['noise'])if r['kind']in ['real_mouse','real_trackpad','mouse_click']];length=57600
tree=ast.parse((root/'train-conditioned-residual.py').read_text(encoding='utf-8'));fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef)and n.name=='grids');exec(compile(ast.Module(body=[fn],type_ignores=[]),'frozen_grids','exec'),globals())
x,s=batch();both=torch.cat([x,s]);long,fine,raw=grids(both);h,q=teacher.initial_state(8,'cuda')
with torch.no_grad():y=teacher(long,h,q,fine_spectrum=fine)[0]
result=dict(waveformPairExactlyEqual=bool(torch.equal(x[0],s[0])),longGridExactlyEqual=bool(torch.equal(long[0],long[4])),fineGridExactlyEqual=bool(torch.equal(fine[0],fine[4])),
    neuralDifferenceMax=float((y[0]-y[4]).abs().max()),neuralPeak=float(y[0].abs().max()),
    optimizerStepsExecuted=0,trainingResultExists=(root/'training-result.json').exists(),
    resolution='Memoize the same frozen teacher result whenever the paired input is identical. Retain exact zero assertion; do not relax tolerance or learn a floating point difference as noise.')
assert result['waveformPairExactlyEqual']and result['longGridExactlyEqual']and result['fineGridExactlyEqual']and not result['trainingResultExists']
(root/'initial-check-diagnostic.json').write_text(json.dumps(result,indent=2));(root/'INITIAL-CHECK-STOP.json').write_text(json.dumps(dict(status='STOPPED_BEFORE_FIRST_OPTIMIZER_STEP',diagnosticSha256=sha(root/'initial-check-diagnostic.json')),indent=2));print(json.dumps(result,indent=2))
