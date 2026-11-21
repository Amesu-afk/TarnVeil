"""Explain a failed frozen gate; no parameter selection or acceptance audio."""
import ast,hashlib,importlib.util,json,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-conditioned-residual-v2-20261023'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'overlap-diagnostic.json').exists()
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
def imp(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
m=imp('conditioned',root/'conditioned-residual-model.py')
head=m.ConditionedResidual().cuda().eval();head.load_state_dict(torch.load(root/'conditioned-3000.pt',map_location='cuda',weights_only=True))
checkpoint=torch.load('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',map_location='cpu',weights_only=True)
teacher=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();teacher.load_state_dict(checkpoint['model'])
def grids(x):
    long=torch.view_as_real(torch.stft(F.pad(x,(544,0)),1024,480,960,torch.hann_window(960,device=x.device),center=False,return_complex=True).transpose(1,2))
    fine=torch.view_as_real(torch.stft(F.pad(x,(304,0)),512,240,480,torch.hann_window(480,device=x.device),center=False,return_complex=True).transpose(1,2))
    return long,fine.reshape(len(x),-1,2,257,2),fine
def evaluate(x):
    long,fine,raw=grids(x);h,q=teacher.initial_state(len(x),'cuda');neural=teacher(long,h,q,fine_spectrum=fine)[0]
    mask,logits,_=head(m.features(raw,neural),head.initial_state(len(x),'cuda'))
    return raw,neural,m.correction(raw,mask),logits.sigmoid()
db=lambda x:float(10*np.log10(max(float(x),1e-30)))
manifest=load(root/'screen/cases.json');quality=load(root/'screen-results.json');rows=[];scene_rows=[]
with torch.no_grad():
    for scene in manifest['cases']:
        if scene['kind']!='mixture':continue
        x,sr=sf.read(scene['input'],dtype='float32');s,ssr=sf.read(scene['target'],dtype='float32');assert sr==ssr==48000
        raw,y,estimate,p=evaluate(torch.tensor(np.stack([x,s]),device='cuda'))
        target=y[0]-y[1];power=target.square().sum(-1).mean(-1)
        meaningful=power>.01*(y[0].square().sum(-1).mean(-1)+y[1].square().sum(-1).mean(-1)+1e-15)
        scene_rows.append(dict(id=scene['id'],speechMaxConfidence=float(p[0,600:1400].max()),
            speechMeaningfulFrames=int(meaningful[600:1400].sum()),speechActivatedFrames=int((p[0,600:1400]>=.9).sum())))
        for event in (r for r in quality['events']if r['id']==scene['id']):
            at=event['event'];lo=(at-480+304)//240;hi=(at+5760+304+239)//240
            sl=slice(lo,hi);t=target[sl];e=estimate[0,sl];n=t.square().sum();after=(t-.5*e).square().sum()
            rows.append(dict(id=scene['id'],event=at,maxConfidence=float(p[0,sl].max()),meanConfidence=float(p[0,sl].mean()),
                meaningfulFraction=float(meaningful[sl].float().mean()),activatedFrames=int((p[0,sl]>=.9).sum()),
                ungatedDiagnosticSpectralPairedResidualGainDb=db(n)-db(after),
                estimateToDesiredEnergyDb=db(e.square().sum())-db(n),
                estimateDesiredCosine=float((t*e).sum()/(t.square().sum()*e.square().sum()).sqrt().clamp_min(1e-30))))
summary=dict(events=len(rows),activatedEvents=sum(r['activatedFrames']>0 for r in rows),
    medianEventMaxConfidence=float(np.median([r['maxConfidence']for r in rows])),
    medianMeaningfulFraction=float(np.median([r['meaningfulFraction']for r in rows])),
    medianUngatedDiagnosticSpectralPairedResidualGainDb=float(np.median([r['ungatedDiagnosticSpectralPairedResidualGainDb']for r in rows])),
    medianEstimateDesiredCosine=float(np.median([r['estimateDesiredCosine']for r in rows])))
result=dict(summary=summary,events=rows,scenes=scene_rows,sourceSha256=sha(Path(__file__)),
    boundary='GPU spectral diagnostic before quiet guard. Ungated correction is diagnostic only, not selected threshold or audio quality acceptance. Same exposed public scenes. Paired teacher residual includes nonlinear speech changes.')
(root/'overlap-diagnostic.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
