"""Isolate one supervised training window; no speech-safety or generalization claim."""
import hashlib,json,shutil
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from wave_reconstruction_model import waveform_features,feature_window,HOP,WINDOW
from wave_reconstruction_current_model import CurrentBasisReconstruction
base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10');root=base/'voice-wave-reconstruction-v3-20261023';source=base/'voice-wave-reconstruction-v1-20261023';load=lambda p:json.loads(p.read_text(encoding='utf-8'));sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
assert not(root/'single-window-diagnostic.json').exists()
def read(path):
    x,sr=sf.read(path,dtype='float32');assert sr==48000;return x
candidates=[]
for c in load(source/'training-cases.json')['cases']:
    if c['split']=='train'and c['kind']=='noise-only':
        d=read(c['correctionTarget']);energy=np.mean(d.reshape(-1,HOP).astype('float64')**2,axis=1);at=int(np.argmax(energy))*HOP;candidates.append((float(energy.max()),c,at))
_,case,at=max(candidates,key=lambda v:v[0]);raw=read(case['input']);processed=read(case['baselineFile']);delta=read(case['correctionTarget']);features,scale=waveform_features(raw,processed);sl=slice(at,at+HOP)
torch.set_num_threads(2);torch.manual_seed(2026102340);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
x=torch.tensor(feature_window(features,at)[None],device='cuda');target=torch.tensor((delta[sl]/scale[sl])[None],device='cuda');base_norm=torch.tensor((processed[sl]/scale[sl])[None],device='cuda');den=target.abs().mean(-1,keepdim=True)+.002*base_norm.abs().mean(-1,keepdim=True)+1e-4
copy_model=CurrentBasisReconstruction().cuda().eval()
with torch.no_grad():copy_model.head.bias[8:]=torch.atanh(torch.tensor(.5,device='cuda'));copy=copy_model.normalized_correction(x)
db=lambda x:float(10*np.log10(max(float(x),1e-30)))
copy_fit=db(target.square().mean())-db((copy-target).square().mean())
model=CurrentBasisReconstruction().cuda().train();optimizer=torch.optim.Adam(model.parameters(),lr=3e-4);history=[]
for step in range(1,2001):
    predicted=model.normalized_correction(x);loss=F.smooth_l1_loss(predicted/den,target/den,beta=.5);optimizer.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);optimizer.step()
    if step%500==0:history.append(dict(step=step,loss=float(loss.detach())))
with torch.no_grad():predicted=model.normalized_correction(x);fit=db(target.square().mean())-db((predicted-target).square().mean());zero=float(model(torch.zeros(1,3,WINDOW,device='cuda'),torch.ones(1,HOP,device='cuda')).abs().max())
result=dict(caseId=case['id'],sourceStart=at,seed=2026102340,steps=2000,manualExactCurrentCopyFitGainDb=copy_fit,learnedSingleWindowFitGainDb=fit,zeroMaximumCorrection=zero,history=history,scriptSha256=sha(Path(__file__)),
    scope='Diagnostic optimization on one fixed previously used public noise-only window, selected by maximum target energy to avoid zero labels. No preservation task, no held-out assessment, no checkpoint saved or quality acceptance. This result cannot certify speech or a useful click suppressor.')
(root/'single-window-diagnostic.json').write_text(json.dumps(result,indent=2),encoding='utf-8');shutil.copyfile(Path(__file__),root/Path(__file__).name);print(json.dumps(result,indent=2))
