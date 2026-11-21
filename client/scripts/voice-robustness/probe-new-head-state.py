"""Frozen new-head onset/state diagnostic; original primary state is never reset."""
import ast,hashlib,importlib.util,json,sys,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-deep-analysis-20261023'
assert not(root/'new-head-state-probe.json').exists()
load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def imp(name,path):
    spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);return m
m=imp('conditioned_residual_base',base/'voice-projective-residual-20261023/conditioned-residual-model.py');projection=imp('projection_probe',base/'voice-projective-residual-20261023/projective-residual-model.py')
sys.path.insert(0,'E:/TarnVeil_GTCRN_Training/smartnet');from smartnet.model import SmartNetConfig,TarnVeilSmartNet
torch.set_num_threads(2);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
checkpoint=torch.load('E:/TarnVeil_GTCRN_Training/smartnet/runs/smartnet-v54-psa-long-20260824-173527/checkpoint-80000.pt',map_location='cpu',weights_only=True)
primary=TarnVeilSmartNet(SmartNetConfig(**checkpoint['model_config'])).cuda().eval();primary.load_state_dict(checkpoint['model'])
head=projection.ProjectiveResidual().cuda().eval();head.load_state_dict(torch.load(base/'voice-projective-residual-20261023/projection-4000.pt',map_location='cuda',weights_only=True))
complex_head=m.ConditionedResidual().cuda().eval();complex_head.load_state_dict(torch.load(base/'voice-neural-basis-residual-20261023/conditioned-3000.pt',map_location='cuda',weights_only=True))
def grids(x):
    long=torch.view_as_real(torch.stft(F.pad(x,(544,0)),1024,480,960,torch.hann_window(960,device=x.device),center=False,return_complex=True).transpose(1,2))
    fine=torch.view_as_real(torch.stft(F.pad(x,(304,0)),512,240,480,torch.hann_window(480,device=x.device),center=False,return_complex=True).transpose(1,2))
    return long,fine.reshape(len(x),-1,2,257,2),fine
db=lambda v:float(10*np.log10(max(float(v),1e-30)));rows=[]
manifest=load(base/'voice-conditioned-residual-v2-20261023/screen/cases.json')
with torch.no_grad():
    for scene in manifest['cases']:
        if scene['kind']!='control':continue
        x,sr=sf.read(scene['input'],dtype='float32');assert sr==48000 and not np.any(x[:144000])
        long,fine,raw=grids(torch.tensor(np.pad(x,(0,48000))[None],device='cuda'));h,q=primary.initial_state(1,'cuda');y=primary(long,h,q,fine_spectrum=fine)[0];features=m.features(raw,y)
        warm,_=head(features,head.initial_state(1,'cuda'));cold,_=head(features[...,600:],head.initial_state(1,'cuda'))
        _,_,hc=complex_head(features[...,:600],complex_head.initial_state(1,'cuda'))
        cm,cp,_=complex_head(features[...,600:620],hc);rm,rp,_=complex_head(features[...,600:620],complex_head.initial_state(1,'cuda'))
        weight=y[:,600:620].square().sum(-1)
        def attenuation(logits):
            p=logits.sigmoid();gain=1-.5*((p-.1)/.9).clamp_min(0)
            return dict(neuralSpectrumRmsGainDb=db((gain.square()*weight).sum()/weight.sum().clamp_min(1e-30)),meanRemovalProbability=float((p*weight).sum()/weight.sum().clamp_min(1e-30)))
        rows.append(dict(id=scene['id'],warmProjectionFirst100ms=attenuation(warm[:,600:620]),resetProjectionFirst100ms=attenuation(cold[:,:20]),
            complexWarmConfidenceMaximum=float(cp.sigmoid().max()),complexResetConfidenceMaximum=float(rp.sigmoid().max()),
            primaryNeverReset=True))
    zero=torch.zeros(1,8,257,1200,device='cuda');logits,_=head(zero,head.initial_state(1,'cuda'))
    silence=[dict(seconds=(at+1)*.005,meanRemovalProbability=float(logits[:,at].sigmoid().mean()))for at in [0,19,59,119,239,599,1199]]
result=dict(rows=rows,zeroInputProbe=silence,scriptSha256=sha(Path(__file__)),
    scope='Frozen GPU diagnostic of new auxiliary heads only, original primary and feature history carried unchanged. Reset point uses known synthetic speech onset as an oracle and is not a deployable fix. Spectral gain before quiet guard, not measured audible gain or full waveform quality. No optimizer updates or private capture.')
(root/'new-head-state-probe.json').write_text(json.dumps(result,indent=2));shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(result,indent=2))
