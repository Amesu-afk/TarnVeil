"""Known-source diagnostics, never available to the runtime model."""
import argparse,hashlib,json,sys
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from slowfast_waveform_model import JointSlowFast,SlowFastWaveform

p=argparse.ArgumentParser();p.add_argument('output',type=Path);a=p.parse_args();root=a.output
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();corpus=load(root/'corpus.json')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet')
from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load(root/'slowfast-1600.pt',map_location='cpu',weights_only=True);model=JointSlowFast(TarnVeilSmartNet(SmartNetConfig(**checkpoint['config']))).cuda().eval();model.load_state_dict(checkpoint['state']);initial=SlowFastWaveform().cuda().eval()
cached={};predictions={}
def data(key):
    if key not in cached:
        r=corpus['registry'][key];x,sr=sf.read(r['wave'],dtype='float32');assert sr==48000 and sha(Path(r['wave']))==r['waveSha256']
        cached[key]=dict(raw=torch.tensor(np.pad(x,(0,48000)),device='cuda')[None],
            long=torch.tensor(np.fromfile(r['long'],dtype='float32').reshape(1,1100,513,2),device='cuda'),
            fine=torch.tensor(np.fromfile(r['fine'],dtype='float32').reshape(1,1100,2,257,2),device='cuda'))
    return cached[key]
def predicted(key):
    if key not in predictions:
        d=data(key)
        with torch.no_grad():predictions[key]=model(d['raw'],d['long'],d['fine'])[0,:480000].cpu().numpy()
    return predictions[key]
def db(x):return float(20*np.log10(max(float(x),1e-20)))
def norm(x):return float(np.linalg.norm(np.asarray(x,dtype='float64')))
rows=[]
with torch.no_grad():
    for s in corpus['cases']:
        if s['kind']!='mixture':continue
        raw=data(s['registry']['input'])['raw'];noise=data(s['registry']['noise'])['raw'];voice=data(s['registry']['target'])['raw'];e=s['eventSample'];sl=slice(e-480,e+5760)
        n=noise[0,:480000].cpu().numpy();v=voice[0,:480000].cpu().numpy();x=raw[0,:480000].cpu().numpy();mix=predicted(s['registry']['input']);clean=predicted(s['registry']['target']);alone=predicted(s['registry']['noise'])
        row=dict(id=s['id'],split=s['split'],family=s['family'],mixtureNoiseFitGainDb=db(norm(n[sl]))-db(norm((mix-v)[sl])),
            sameNoiseAloneGainDb=db(norm(n[sl]))-db(norm(alone[sl])),cleanOnlyCorrectionToSpeechDb=db(norm((clean-v)[sl]))-db(norm(v[sl])))
        for name,bank in [('initialBank',initial),('trainedBank',model.fast)]:
            cx,scale=bank.encode(raw);cn,_=bank.encode(noise);bound=cx.abs()+.1*scale
            feasible=cn.clamp(-bound,bound);oracle=raw-bank.synthesize(feasible,raw.shape[-1]);unbounded=raw-bank.synthesize(cn,raw.shape[-1])
            o=oracle[0,:480000].cpu().numpy();u=unbounded[0,:480000].cpu().numpy()
            row[name]=dict(boundedOracleGainDb=db(norm(n[sl]))-db(norm((o-v)[sl])),unboundedOracleGainDb=db(norm(n[sl]))-db(norm((u-v)[sl])),
                fractionNoiseLatentEnergyOutsideBound=float((cn.square()*(cn.abs()>bound)).sum()/cn.square().sum().clamp_min(1e-20)))
        rows.append(row)
summary={}
for split in ['train','development']:
    part=[r for r in rows if r['split']==split]
    summary[split]=dict(medianMixtureNoiseFitGainDb=float(np.median([r['mixtureNoiseFitGainDb']for r in part])),
        medianSameNoiseAloneGainDb=float(np.median([r['sameNoiseAloneGainDb']for r in part])),
        initialBoundedOracleGainDb=float(np.median([r['initialBank']['boundedOracleGainDb']for r in part])),
        trainedBoundedOracleGainDb=float(np.median([r['trainedBank']['boundedOracleGainDb']for r in part])),
        trainedUnboundedOracleGainDb=float(np.median([r['trainedBank']['unboundedOracleGainDb']for r in part])),
        medianClippedNoiseLatentEnergyFraction=float(np.median([r['trainedBank']['fractionNoiseLatentEnergyOutsideBound']for r in part])))
result=dict(summary=summary,rows=rows,checkpointSha256=sha(root/'slowfast-1600.pt'),sourceSha256=sha(Path(__file__)),
    boundary='Same physical public speech/noise pairs and already known scenes. Oracle uses unavailable source noise; it is a feasible example, not a unique upper bound or trained result. Noise-alone gain does not prove performance under speech.')
(root/'component-diagnostic.json').write_text(json.dumps(result,indent=2),encoding='utf-8');print(json.dumps(summary,indent=2),flush=True)
