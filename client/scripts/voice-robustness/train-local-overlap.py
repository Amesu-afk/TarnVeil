"""One fixed public-data run; no selection using evaluation or private audio."""
import hashlib,importlib.util,json,shutil,time
from pathlib import Path
import numpy as np
import soundfile as sf
import torch
from torch.nn import functional as F

base=Path('E:/TarnVeil_AudioLab/01a14ffa-c22b-7cc0-a30d-a58aca4ebd10')
root=base/'voice-overlap-localnet-20261022';root.mkdir()
script=Path(__file__).with_name('local-overlap-mask.py')
spec=importlib.util.spec_from_file_location('net',script);net=importlib.util.module_from_spec(spec);spec.loader.exec_module(net)
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
source=Path('output/voice-quiet-click-model-v2-20261021/training-sources.json')
sources=json.loads(source.read_text())
for corpus in [Path('output/voice-quiet-click-repair-20261021/development/click/cases.json'),base/'voice-click-fused-reserve-20261022/click/cases.json']:
    m=json.loads(corpus.read_text());speakers={r['speaker']for r in m['cases']}
    assert not speakers & {r['speaker'] for r in sources['speech']}
torch.set_num_threads(2);torch.manual_seed(2026102237);torch.backends.cuda.matmul.allow_tf32=False;torch.backends.cudnn.allow_tf32=False
rng=np.random.default_rng(2026102237)
assert torch.cuda.is_available()
plan=dict(parameters=net.PARAMETERS,steps=600,seed=2026102237,learningRate=.002,batch=8,
          sourceManifestSha256=sha(source),trainerSha256=sha(Path(__file__)),modelSourceSha256=sha(script),
          snapshots=[600],trainingScope='Public source-disjoint speech and noise from original fine-tune manifest. No private audio. No model selection on development. Additional local spectral mask, not replacement of repair1600 weights.',
          augmentation='Random.5s crops, recorded mouse peak-centered noise,0.6-1.6x noise speed, relative speech/noise peaks. Half mixed,quarter clean,quarter noise-only; loudness -36..6dB; causal100ms feature energy normalization.',
          gates=dict(cleanWholeRegressionMaxDb=.2,clean100msRegressionMaxDb=1,overlapMedianGainMinDb=1,overlapP10RegressionMaxDb=.2))
(root/'plan-before-training.json').write_text(json.dumps(plan,indent=2));(root/'training-sources.json').write_bytes(source.read_bytes())
for p in [script,Path(__file__)]:shutil.copyfile(p,root/p.name)
def read(r):
 p=Path(r['path']);assert sha(p)==r['sha256'];x,sr=sf.read(p,dtype='float32',always_2d=True);assert sr==48000;return x.mean(1)
speech=[read(r) for r in sources['speech']]
noise=[read(r)[:480000] for r in sources['noise']]
noise=[x for x in noise if len(x)>1000 and np.max(abs(x))>1e-6]
def crop(x,n=24000,hit=False):
 if hit:
  pos=int(rng.choice(np.flatnonzero(abs(x)>.3*np.max(abs(x)))))
  start=int(np.clip(pos-int(rng.integers(1000,n-1000)),0,max(0,len(x)-n)))
 else:start=int(rng.integers(max(1,len(x)-n+1)))
 return np.pad(x[start:start+n],(0,max(0,n-len(x[start:start+n]))))
def batch():
 ss=[];nn=[]
 for i in range(8):
  s=crop(speech[int(rng.integers(len(speech)))]);s=s*(.2/max(np.max(abs(s)),1e-6))
  speed=float(rng.uniform(.6,1.6));n=crop(noise[int(rng.integers(len(noise)))],int(24000*speed)+2,True)
  n=np.interp(np.arange(24000)*speed,np.arange(len(n)),n).astype('float32');n*=float(rng.uniform(.012,.15))/max(np.max(abs(n)),1e-6)
  if i<2:n.fill(0)
  elif i<4:s.fill(0)
  level=10**(float(rng.uniform(-36,6))/20);ss.append(s*level);nn.append(n*level)
 return torch.tensor(np.array(ss),device='cuda'),torch.tensor(np.array(nn),device='cuda')
model=net.LocalOverlapMask().cuda().train();opt=torch.optim.Adam(model.parameters(),lr=.002)
start=time.monotonic();history=[]
print(json.dumps(dict(parameters=sum(p.numel() for p in model.parameters()),speech=len(speech),noise=len(noise),GPU=torch.cuda.get_device_name(0))),flush=True)
for step in range(1,601):
 s,n=batch();S,N=net.spectra(s),net.spectra(n);X=S+N
 pred=model(net.features(X));ps,pn=S.abs().square(),N.abs().square();voice=ps/(ps+pn+1e-18)
 ideal=voice.sqrt().clamp(.125,1)
 # Equalize bins by local input energy, retain voice and clean controls strongly.
 weight=(ps+pn)/(ps+pn).mean((-2,-1),keepdim=True).clamp_min(1e-18)
 weight=weight.clamp(max=30)
 clean=(1-pred[:2]).square().mean()
 spectral=((pred-ideal).square()*weight*(1+4*voice)).mean()
 loss=spectral+8*clean
 assert torch.isfinite(loss)
 opt.zero_grad(set_to_none=True);loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),3);opt.step()
 if step%50==0:
  row=dict(step=step,seconds=time.monotonic()-start,loss=float(loss.detach()),spectral=float(spectral.detach()),clean=float(clean.detach()));history.append(row);print(json.dumps(row),flush=True)
model.cpu().eval();torch.save(model.state_dict(),root/'local-mask-600.pt')
dummy=torch.randn(1,3,32,257)
torch.onnx.export(model,(dummy,),str(root/'local-mask-600.onnx'),input_names=['features'],output_names=['gain'],dynamic_axes={'features':{0:'batch',2:'frames'},'gain':{0:'batch',1:'frames'}},opset_version=18,dynamo=False)
(root/'training-result.json').write_text(json.dumps(dict(history=history,seconds=time.monotonic()-start,checkpointSha256=sha(root/'local-mask-600.pt'),onnxSha256=sha(root/'local-mask-600.onnx'),planSha256=sha(root/'plan-before-training.json')),indent=2));print('TRAINING COMPLETE',flush=True)
