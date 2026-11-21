"""Mandatory learnability gate before any quality claim or wider inference."""
import argparse,hashlib,json,sys
from pathlib import Path
import numpy as np
import torch

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output;folder=root/'decoder-continuous-800'
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
plan=load(root/'plan-before-render.json');run=load(root/'cache-run.json');training=load(folder/'training-result.json');assert sha(folder/'decoder-800.pt')==training['checkpointSha256']
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load(folder/'decoder-800.pt',map_location='cpu',weights_only=True);model=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();model.load_state_dict(checkpoint['model'])
lookup={r['id']:r for r in run['rows']};rows=[];db=lambda x:float(20*np.log10(max(float(x),1e-20)))
with torch.no_grad():
    for s in plan['cases']:
        r=lookup[s['id']];n=len(r['frames']);path=root/'cache'/s['id']
        if not n:rows.append(dict(id=s['id'],split=s['split'],kind=s['kind'],exactZero=True));continue
        read=lambda name,shape:torch.tensor(np.fromfile(path/name,dtype='float32').reshape(shape),device='cuda')
        long=read('full-long.f32',(1,1100,513,2));fine=read('full-fine.f32',(1,1100,2,257,2));h,q=model.initial_state(1,'cuda')
        result=model(long,h,q,fine_spectrum=fine)[0].reshape(1100,2,257,2)[r['frames']]
        baseline=read('enhanced.f32',(n,2,257,2));raw=read('fine.f32',(n,2,257,2));logits=read('logits.f32',(n,6,257));targets=read('targets.f32',(n,2,257))
        ideal=baseline+raw*(torch.sigmoid(6-targets)-torch.sigmoid(6-logits[:,[0,3]]))[...,None]
        norm=float(torch.linalg.vector_norm(ideal-baseline));error=float(torch.linalg.vector_norm(ideal-result))
        rows.append(dict(id=s['id'],split=s['split'],kind=s['kind'],family=s['family'],complexCorrectionFitGainDb=db(norm)-db(error),
                         maximumSpectrumChange=float((baseline-result).abs().max())))
summary={}
for split in ['train','development']:
    mix=[r for r in rows if r['split']==split and r['kind']=='mixture']
    summary[split]=dict(medianComplexCorrectionFitGainDb=float(np.median([r['complexCorrectionFitGainDb']for r in mix])),
        mouseMedianFitGainDb=float(np.median([r['complexCorrectionFitGainDb']for r in mix if r['family']=='mouse'])),
        keyboardMedianFitGainDb=float(np.median([r['complexCorrectionFitGainDb']for r in mix if r['family']=='keyboard'])))
passed=summary['train']['medianComplexCorrectionFitGainDb']>=3
result=dict(summary=summary,fitGatePassed=passed,rows=rows,checkpointSha256=training['checkpointSha256'],
    boundary='Native GPU diagnostic against exact original WASM targets. Fit is not click attenuation, speech volume or perceptual quality. Failed learning gate stops promotion and wider quality inference.',
    next='Run original streaming WASM/quiet-guard quality gates only if fit gate passes.',acceptedImprovement=False)
(folder/'learning-gate.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(dict(summary=summary,fitGatePassed=passed),indent=2))
